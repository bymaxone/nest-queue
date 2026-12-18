/**
 * @fileoverview Unit tests for the actions of the administration surface: the order of the checks
 * (declaration, `isActionable`, actor, job id), that a refusal touches nothing, and that each
 * outcome maps to the documented answer or error. `QueueService` is a stand-in.
 * @layer admin/services
 */

import type { QueueException, QueueService } from '@bymax-one/nest-queue'
import type { IQueueAdminAuditSink } from '../types/admin.types'
import { resolveAdminOptions } from '../config/resolve-admin-options'
import { QueueActionsService } from './queue-actions.service'

const ACTOR = { actor: { id: 'ops-1', tenantId: 't1' } }

/** The stand-in `QueueService` and the service over it, with `email` actionable and `sms` not. */
function build(
  timeoutMs = 5000,
  enqueueTimeoutMs = Math.min(5000, timeoutMs),
  audit: IQueueAdminAuditSink = { record: jest.fn() }
): {
  service: QueueActionsService
  queues: Record<'pauseQueue' | 'resumeQueue' | 'retryJob' | 'removeJob' | 'bulkFailed', jest.Mock>
} {
  const queues = {
    pauseQueue: jest.fn().mockResolvedValue(undefined),
    resumeQueue: jest.fn().mockResolvedValue(undefined),
    retryJob: jest.fn().mockResolvedValue('retried'),
    removeJob: jest.fn().mockResolvedValue('removed'),
    bulkFailed: jest.fn().mockResolvedValue({
      affected: 3,
      remaining: 2,
      isComplete: false,
      isOutcomeKnown: true
    })
  }
  const resolved = resolveAdminOptions({
    queues: [
      { name: 'email', label: 'E-mail', isActionable: true },
      { name: 'sms', label: 'SMS' }
    ],
    timeoutMs,
    audit
  })
  const service = new QueueActionsService(resolved, queues as unknown as QueueService, {
    enqueueTimeoutMs
  })
  return { service, queues }
}

/** The code and status a rejected call carries. */
async function failure(run: Promise<unknown>): Promise<{ code: string; status: number }> {
  try {
    await run
  } catch (err) {
    const exception = err as QueueException
    const { error } = exception.getResponse() as { error: { code: string } }
    return { code: error.code, status: exception.getStatus() }
  }
  throw new Error('no failure')
}

/** The details a rejected call carries. */
async function detailsOf(run: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await run
  } catch (err) {
    const { error } = (err as QueueException).getResponse() as {
      error: { details: Record<string, unknown> }
    }
    return error.details
  }
  throw new Error('no failure')
}

describe('pauseQueue and resumeQueue', () => {
  it('pause a declared actionable queue and report the state they left it in', async () => {
    const { service, queues } = build()

    await expect(service.pauseQueue('email', ACTOR)).resolves.toStrictEqual({
      name: 'email',
      isPaused: true
    })
    await expect(service.resumeQueue('email', ACTOR)).resolves.toStrictEqual({
      name: 'email',
      isPaused: false
    })

    expect(queues.pauseQueue).toHaveBeenCalledWith('email')
    expect(queues.resumeQueue).toHaveBeenCalledWith('email')
  })

  it.each(['pauseQueue', 'resumeQueue'] as const)(
    '%s refuses a name that was not declared, and opens nothing',
    async (action) => {
      const { service, queues } = build()

      expect(await failure(service[action]('typo', ACTOR))).toStrictEqual({
        code: 'queue.queue_not_found',
        status: 404
      })
      expect(queues.pauseQueue).not.toHaveBeenCalled()
      expect(queues.resumeQueue).not.toHaveBeenCalled()
    }
  )

  it.each(['pauseQueue', 'resumeQueue'] as const)(
    '%s refuses a declared queue that is not actionable',
    async (action) => {
      const { service, queues } = build()

      expect(await failure(service[action]('sms', ACTOR))).toStrictEqual({
        code: 'queue.queue_not_actionable',
        status: 409
      })
      expect(queues[action]).not.toHaveBeenCalled()
    }
  )

  it.each(['pauseQueue', 'resumeQueue'] as const)(
    '%s refuses a call with no actor',
    async (action) => {
      const { service, queues } = build()

      expect(await failure(service[action]('email', undefined as never))).toStrictEqual({
        code: 'queue.audit_actor_required',
        status: 400
      })
      expect(queues[action]).not.toHaveBeenCalled()
    }
  )
})

describe('the actor', () => {
  it.each([
    ['no context', undefined],
    ['a context that is not an object', 'ops'],
    ['no actor', {}],
    ['an actor that is not an object', { actor: 'ops' }],
    ['an actor with no id', { actor: {} }],
    ['an empty id', { actor: { id: '' } }],
    ['an id that is not a string', { actor: { id: 4 } }],
    ['a tenant that is not a string', { actor: { id: 'a', tenantId: 4 } }]
  ])('is refused when it is %s', async (_name, context) => {
    const { service, queues } = build()

    expect(await failure(service.pauseQueue('email', context as never))).toStrictEqual({
      code: 'queue.audit_actor_required',
      status: 400
    })
    expect(queues.pauseQueue).not.toHaveBeenCalled()
  })

  it('accepts an actor with no tenant', async () => {
    const { service } = build()

    await expect(service.pauseQueue('email', { actor: { id: 'a' } })).resolves.toBeDefined()
  })

  it('is checked after the queue, so a name that does not exist is a 404 whatever the actor', async () => {
    const { service } = build()

    expect(await failure(service.pauseQueue('typo', undefined as never))).toStrictEqual({
      code: 'queue.queue_not_found',
      status: 404
    })
  })
})

describe('retryJob', () => {
  it('moves a failed job to waiting and says so', async () => {
    const { service, queues } = build()

    await expect(service.retryJob('email', '7', ACTOR)).resolves.toStrictEqual({
      id: '7',
      state: 'waiting'
    })
    expect(queues.retryJob).toHaveBeenCalledWith('email', '7')
  })

  it('answers a job that is not failed with a conflict', async () => {
    const { service, queues } = build()
    queues.retryJob.mockResolvedValue('not-failed')

    expect(await failure(service.retryJob('email', '7', ACTOR))).toStrictEqual({
      code: 'queue.invalid_job_state',
      status: 409
    })
  })

  it('answers a job that does not exist with a 404', async () => {
    const { service, queues } = build()
    queues.retryJob.mockResolvedValue('missing')

    expect(await failure(service.retryJob('email', '7', ACTOR))).toStrictEqual({
      code: 'queue.job_not_found',
      status: 404
    })
  })

  it.each([
    ['a queue that is not declared', 'typo', '7', 'queue.queue_not_found'],
    ['a queue that is not actionable', 'sms', '7', 'queue.queue_not_actionable'],
    ['an empty id', 'email', '', 'queue.invalid_query'],
    ['an id that is not a string', 'email', 7, 'queue.invalid_query'],
    ['an id of 256 characters', 'email', 'x'.repeat(256), 'queue.invalid_query'],
    ['an id with a lone surrogate', 'email', 'a\ud800', 'queue.invalid_query']
  ])('refuses %s and touches nothing', async (_name, queue, jobId, code) => {
    const { service, queues } = build()

    expect((await failure(service.retryJob(queue, jobId as string, ACTOR))).code).toBe(code)
    expect(queues.retryJob).not.toHaveBeenCalled()
  })

  it('names the id parameter for an id that was refused', async () => {
    const { service } = build()

    expect(await detailsOf(service.retryJob('email', '', ACTOR))).toStrictEqual({ reason: 'jobId' })
  })

  it('accepts an id of exactly 255 characters', async () => {
    const { service, queues } = build()

    await expect(service.retryJob('email', 'x'.repeat(255), ACTOR)).resolves.toBeDefined()
    expect(queues.retryJob).toHaveBeenCalledTimes(1)
  })

  it('checks the actor before the job id', async () => {
    const { service } = build()

    expect((await failure(service.retryJob('email', '', undefined as never))).code).toBe(
      'queue.audit_actor_required'
    )
  })
})

describe('removeJob', () => {
  it('removes a job and says so', async () => {
    const { service, queues } = build()

    await expect(service.removeJob('email', '7', ACTOR)).resolves.toStrictEqual({
      id: '7',
      status: 'removed'
    })
    expect(queues.removeJob).toHaveBeenCalledWith('email', '7')
  })

  it('answers a job that is already gone with status missing, not an error', async () => {
    const { service, queues } = build()
    queues.removeJob.mockResolvedValue('missing')

    await expect(service.removeJob('email', '7', ACTOR)).resolves.toStrictEqual({
      id: '7',
      status: 'missing'
    })
  })

  it('answers a job that is being processed with a conflict', async () => {
    const { service, queues } = build()
    queues.removeJob.mockResolvedValue('not-removable')

    expect(await failure(service.removeJob('email', '7', ACTOR))).toStrictEqual({
      code: 'queue.invalid_job_state',
      status: 409
    })
  })

  it.each([
    ['a queue that is not declared', 'typo', '7', 'queue.queue_not_found'],
    ['a queue that is not actionable', 'sms', '7', 'queue.queue_not_actionable'],
    ['an empty id', 'email', '', 'queue.invalid_query']
  ])('refuses %s and touches nothing', async (_name, queue, jobId, code) => {
    const { service, queues } = build()

    expect((await failure(service.removeJob(queue, jobId, ACTOR))).code).toBe(code)
    expect(queues.removeJob).not.toHaveBeenCalled()
  })
})

describe('the deadline', () => {
  it('answers a Redis that does not reply as the connection timeout', async () => {
    const { service, queues } = build(20)
    queues.pauseQueue.mockReturnValue(new Promise(() => undefined))

    expect(await failure(service.pauseQueue('email', ACTOR))).toStrictEqual({
      code: 'queue.connection_timeout',
      status: 503
    })
  })

  it('names the call that could not be completed', async () => {
    const { service, queues } = build()
    for (const mock of Object.values(queues)) mock.mockRejectedValue(new Error('down'))

    expect(await detailsOf(service.pauseQueue('email', ACTOR))).toMatchObject({
      operation: 'pauseQueue'
    })
    expect(await detailsOf(service.resumeQueue('email', ACTOR))).toMatchObject({
      operation: 'resumeQueue'
    })
    expect(await detailsOf(service.retryJob('email', '7', ACTOR))).toMatchObject({
      operation: 'retryJob'
    })
    expect(await detailsOf(service.removeJob('email', '7', ACTOR))).toMatchObject({
      operation: 'removeJob'
    })
  })

  it('reports any other failure of the write as the same unavailable error, without its text', async () => {
    const { service, queues } = build()
    queues.retryJob.mockRejectedValue(new Error('secret host 10.0.0.1'))

    const failed = await service.retryJob('email', '7', ACTOR).catch((err: unknown) => err)

    expect(JSON.stringify((failed as QueueException).getResponse())).not.toContain('10.0.0.1')
    expect((failed as QueueException).getStatus()).toBe(503)
  })

  it('falls back to the module deadline when the options gave none', async () => {
    const resolved = resolveAdminOptions({
      queues: [{ name: 'email', label: 'E', isActionable: true }],
      audit: { record: jest.fn() }
    })
    const queues = { pauseQueue: jest.fn().mockReturnValue(new Promise(() => undefined)) }
    const service = new QueueActionsService(resolved, queues as unknown as QueueService, {
      enqueueTimeoutMs: 20
    })

    expect((await failure(service.pauseQueue('email', ACTOR))).code).toBe(
      'queue.connection_timeout'
    )
  })
})

describe.each([
  ['requeueFailed', 'requeue', 'olderThan'],
  ['discardFailed', 'discard', 'olderThanMs']
] as const)('%s', (method, kind, cutoff) => {
  it('runs the bulk write and reports the counts under the declared name', async () => {
    const { service, queues } = build()

    const result = await service[method]('email', { limit: 10, isDryRun: true }, ACTOR)

    expect(result).toStrictEqual({
      name: 'email',
      affectedCount: 3,
      remainingCount: 2,
      isComplete: false,
      isOutcomeKnown: true,
      isDryRun: true
    })
    expect(queues.bulkFailed).toHaveBeenCalledWith('email', kind, { limit: 10, isDryRun: true })
  })

  it('says in the serialized result that a write was still in flight at the deadline', async () => {
    const { service, queues } = build()
    queues.bulkFailed.mockResolvedValue({
      affected: 500,
      remaining: 700,
      isComplete: false,
      isOutcomeKnown: false
    })

    const result = await service[method]('email', { limit: 1000, isDryRun: false }, ACTOR)

    expect(JSON.parse(JSON.stringify(result))).toStrictEqual({
      name: 'email',
      affectedCount: 500,
      remainingCount: 700,
      isComplete: false,
      isOutcomeKnown: false,
      isDryRun: false
    })
  })

  it('defaults the limit to maxBulkSize and a real run', async () => {
    const { service, queues } = build()

    expect((await service[method]('email', undefined, ACTOR)).isDryRun).toBe(false)
    expect(queues.bulkFailed).toHaveBeenCalledWith('email', kind, { limit: 1000, isDryRun: false })
  })

  it('sends no cutoff key at all when the caller gave none', async () => {
    const { service, queues } = build()

    await service[method]('email', undefined, ACTOR)

    const [sent] = queues.bulkFailed.mock.calls as unknown[][]
    expect(sent?.[2]).toStrictEqual({ limit: 1000, isDryRun: false })
  })

  it('names the call in the error of a Redis that fails', async () => {
    const { service, queues } = build()
    queues.bulkFailed.mockRejectedValue(new Error('down'))

    expect((await detailsOf(service[method]('email', {}, ACTOR))).operation).toBe(method)
  })

  it('stops waiting one second after the admin deadline, and not before', async () => {
    jest.useFakeTimers()
    try {
      const { service, queues } = build(300, 100)
      queues.bulkFailed.mockReturnValue(new Promise(() => undefined))
      let code = ''
      const run = service[method]('email', {}, ACTOR).catch((err: unknown) => {
        code = ((err as QueueException).getResponse() as { error: { code: string } }).error.code
      })

      await jest.advanceTimersByTimeAsync(1299)
      expect(code).toBe('')
      await jest.advanceTimersByTimeAsync(1)
      await run
      expect(code).toBe('queue.connection_timeout')
    } finally {
      jest.useRealTimers()
    }
  })

  it('refuses a limit above maxBulkSize before touching the queue', async () => {
    const { service, queues } = build()

    expect(await failure(service[method]('email', { limit: 1001 }, ACTOR))).toStrictEqual({
      code: 'queue.limit_exceeded',
      status: 400
    })
    expect(queues.bulkFailed).not.toHaveBeenCalled()
  })

  it('refuses an undeclared queue, a read-only one and a missing actor, in that order', async () => {
    const { service, queues } = build()

    expect((await failure(service[method]('nope', {}, ACTOR))).code).toBe('queue.queue_not_found')
    expect((await failure(service[method]('sms', {}, ACTOR))).code).toBe(
      'queue.queue_not_actionable'
    )
    expect((await failure(service[method]('email', {}, {} as typeof ACTOR))).code).toBe(
      'queue.audit_actor_required'
    )
    expect(queues.bulkFailed).not.toHaveBeenCalled()
  })

  it('passes a cutoff on as an epoch time', async () => {
    const { service, queues } = build()
    const value = cutoff === 'olderThan' ? '2026-01-01T00:00:00.000Z' : 0

    await service[method]('email', { [cutoff]: value }, ACTOR)

    expect(queues.bulkFailed).toHaveBeenCalledWith('email', kind, {
      limit: 1000,
      isDryRun: false,
      before: expect.any(Number) as number
    })
  })

  it('answers a Redis that does not reply as the connection timeout', async () => {
    const { service, queues } = build(20, 20)
    queues.bulkFailed.mockReturnValue(new Promise(() => undefined))

    expect((await failure(service[method]('email', {}, ACTOR))).code).toBe(
      'queue.connection_timeout'
    )
  })

  it('waits past an admin deadline shorter than the call, so a batch that stopped in time is not a timeout', async () => {
    const { service, queues } = build(5)
    queues.bulkFailed.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({ affected: 1, remaining: 0, isComplete: false, isOutcomeKnown: true })
          }, 50)
        })
    )

    expect((await service[method]('email', {}, ACTOR)).affectedCount).toBe(1)
  })
})
