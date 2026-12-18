/**
 * @fileoverview Unit tests for the audit trail of the administration actions: that no action runs
 * without a sink, that one event follows every outcome (refusals included) after the work is done,
 * that it names only what the host passed, and that a sink that fails or hangs never changes the
 * answer. `QueueService` is a stand-in.
 * @layer admin/services
 */

import { Logger } from '@nestjs/common'
import type { QueueException, QueueService } from '@bymax-one/nest-queue'

import { resolveAdminOptions } from '../config/resolve-admin-options'
import type { IQueueAdminAuditSink, QueueAdminAuditEvent } from '../types/admin.types'
import { QueueActionsService } from './queue-actions.service'

const ACTOR = { actor: { id: 'ops-1', tenantId: 't1' } }

/** One call of the service under test. */
type Call = (service: QueueActionsService) => Promise<unknown>

/** Types a call, so a table of them needs no return type on each. */
function call(run: Call): Call {
  return run
}

type Mocks = Record<
  'pauseQueue' | 'resumeQueue' | 'retryJob' | 'removeJob' | 'bulkFailed',
  jest.Mock
>

/** The longest delay a timer can wait: one more and it fires after a millisecond. */
const MAX_TIMER_MS = 2_147_483_647

/** The stand-in `QueueService` and a service over it, with `email` actionable and `sms` not. */
function build(
  audit: IQueueAdminAuditSink | undefined,
  timeoutMs = 5000
): { service: QueueActionsService; queues: Mocks } {
  const queues = {
    pauseQueue: jest.fn().mockResolvedValue(undefined),
    resumeQueue: jest.fn().mockResolvedValue(undefined),
    retryJob: jest.fn().mockResolvedValue('retried'),
    removeJob: jest.fn().mockResolvedValue('removed'),
    bulkFailed: jest
      .fn()
      .mockResolvedValue({ affected: 3, remaining: 2, isComplete: false, isOutcomeKnown: true })
  }
  const resolved = resolveAdminOptions({
    queues: [
      { name: 'email', label: 'E-mail', isActionable: true },
      { name: 'sms', label: 'SMS' }
    ],
    timeoutMs,
    ...(audit === undefined ? {} : { audit })
  })
  const service = new QueueActionsService(resolved, queues as unknown as QueueService, {
    enqueueTimeoutMs: Math.min(timeoutMs, 5000)
  })
  return { service, queues }
}

/** A sink that keeps what it was handed. */
function recorder(): { sink: IQueueAdminAuditSink; events: QueueAdminAuditEvent[] } {
  const events: QueueAdminAuditEvent[] = []
  return { sink: { record: (event) => void events.push(event) }, events }
}

/** The code a rejected call carries. */
async function codeOf(run: Promise<unknown>): Promise<string> {
  try {
    await run
  } catch (err) {
    return ((err as QueueException).getResponse() as { error: { code: string } }).error.code
  }
  throw new Error('no failure')
}

const CALLS: readonly (readonly [string, Call])[] = [
  ['pauseQueue', call((s) => s.pauseQueue('email', ACTOR))],
  ['resumeQueue', call((s) => s.resumeQueue('email', ACTOR))],
  ['retryJob', call((s) => s.retryJob('email', '7', ACTOR))],
  ['removeJob', call((s) => s.removeJob('email', '7', ACTOR))],
  ['requeueFailed', call((s) => s.requeueFailed('email', {}, ACTOR))],
  ['discardFailed', call((s) => s.discardFailed('email', {}, ACTOR))]
]

describe('a module with no audit sink', () => {
  it.each(CALLS)(
    '%s is refused as admin_actions_disabled and touches nothing',
    async (_n, call) => {
      const { service, queues } = build(undefined)

      expect(await codeOf(call(service))).toBe('queue.admin_actions_disabled')
      for (const mock of Object.values(queues)) expect(mock).not.toHaveBeenCalled()
    }
  )

  it('answers 503, even for a name that was not declared', async () => {
    const { service } = build(undefined)

    try {
      await service.pauseQueue('nope', ACTOR)
    } catch (err) {
      expect((err as QueueException).getStatus()).toBe(503)
      return
    }
    throw new Error('no failure')
  })
})

const RAN: readonly (readonly [string, Call, string, string | null, number | null])[] = [
  ['pauseQueue', call((s) => s.pauseQueue('email', ACTOR)), 'pause', null, null],
  ['resumeQueue', call((s) => s.resumeQueue('email', ACTOR)), 'resume', null, null],
  ['retryJob', call((s) => s.retryJob('email', '7', ACTOR)), 'retry_job', '7', 1],
  ['removeJob', call((s) => s.removeJob('email', '7', ACTOR)), 'remove_job', '7', 1],
  ['requeueFailed', call((s) => s.requeueFailed('email', {}, ACTOR)), 'requeue_failed', null, 3],
  ['discardFailed', call((s) => s.discardFailed('email', {}, ACTOR)), 'discard_failed', null, 3]
]

describe('the event of an action that ran', () => {
  it.each(RAN)(
    '%s records one completed event',
    async (_name, call, action, jobId, affectedCount) => {
      const { sink, events } = recorder()
      const { service } = build(sink)

      await call(service)

      expect(events).toHaveLength(1)
      expect(events[0]).toStrictEqual({
        action,
        queueName: 'email',
        jobId,
        actor: { id: 'ops-1', tenantId: 't1' },
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/) as string,
        phase: 'completed',
        affectedCount,
        isDryRun: false,
        errorCode: null
      })
    }
  )

  it('records a removal of a job that was already gone as zero jobs changed', async () => {
    const { sink, events } = recorder()
    const { service, queues } = build(sink)
    queues.removeJob.mockResolvedValue('missing')

    await service.removeJob('email', '7', ACTOR)

    expect(events[0]).toMatchObject({ phase: 'completed', affectedCount: 0 })
  })

  it('records a dry run as one', async () => {
    const { sink, events } = recorder()
    const { service } = build(sink)

    await service.requeueFailed('email', { isDryRun: true }, ACTOR)

    expect(events[0]).toMatchObject({ isDryRun: true, phase: 'completed' })
  })

  it('records the event after the work, not before', async () => {
    const order: string[] = []
    const { service, queues } = build({ record: () => void order.push('record') })
    queues.pauseQueue.mockImplementation(() => Promise.resolve(void order.push('pause')))

    await service.pauseQueue('email', ACTOR)

    expect(order).toStrictEqual(['pause', 'record'])
  })

  it('carries the id and the tenant of the actor and nothing else of it', async () => {
    const { sink, events } = recorder()
    const { service } = build(sink)
    const actor = { id: 'ops-1', token: 'SECRET', roles: ['root'] }

    await service.pauseQueue('email', { actor })

    expect(events[0]?.actor).toStrictEqual({ id: 'ops-1' })
    expect(JSON.stringify(events[0])).not.toContain('SECRET')
  })

  it('hands the sink a frozen event of its own', async () => {
    const { sink, events } = recorder()
    const { service } = build(sink)
    await service.pauseQueue('email', ACTOR)
    await service.pauseQueue('email', ACTOR)

    expect(events[0]).not.toBe(events[1])
    expect(Object.isFrozen(events[0])).toBe(true)
    expect(Object.isFrozen(events[0]?.actor)).toBe(true)
    expect(events[0]?.actor).not.toBe(ACTOR.actor)
  })
})

const REFUSED: readonly (readonly [string, Call, string])[] = [
  ['an undeclared queue', call((s) => s.pauseQueue('nope', ACTOR)), 'queue.queue_not_found'],
  [
    'a queue that is not actionable',
    call((s) => s.pauseQueue('sms', ACTOR)),
    'queue.queue_not_actionable'
  ],
  ['a bad job id', call((s) => s.retryJob('email', '', ACTOR)), 'queue.invalid_query'],
  [
    'a limit above the bound',
    call((s) => s.requeueFailed('email', { limit: 99_999 }, ACTOR)),
    'queue.limit_exceeded'
  ]
]

describe('the event of an action that ended in an error', () => {
  it.each(REFUSED)('records a refusal for %s as failed, with its code', async (_n, call, code) => {
    const { sink, events } = recorder()
    const { service } = build(sink)

    expect(await codeOf(call(service))).toBe(code)

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ phase: 'failed', affectedCount: null, errorCode: code })
  })

  it('records the code of a job that is not there', async () => {
    const { sink, events } = recorder()
    const { service, queues } = build(sink)
    queues.retryJob.mockResolvedValue('missing')

    expect(await codeOf(service.retryJob('email', '9', ACTOR))).toBe('queue.job_not_found')

    expect(events[0]).toMatchObject({
      phase: 'failed',
      jobId: '9',
      errorCode: 'queue.job_not_found'
    })
  })

  it('records a Redis that failed as a connection timeout', async () => {
    const { sink, events } = recorder()
    const { service, queues } = build(sink)
    queues.pauseQueue.mockRejectedValue(new Error('boom'))

    expect(await codeOf(service.pauseQueue('email', ACTOR))).toBe('queue.connection_timeout')

    expect(events[0]).toMatchObject({ phase: 'failed', errorCode: 'queue.connection_timeout' })
  })

  /** The event names who was admitted, not whatever the host's context says once the work ends. */
  it.each([
    ['another id', 'ops-2'],
    ['an unusable id', '']
  ])(
    'attributes a call to the actor it was admitted with when the host sets %s meanwhile',
    async (_name, later) => {
      const { sink, events } = recorder()
      const { service, queues } = build(sink)
      let finish: () => void = () => undefined
      queues.pauseQueue.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
      const context = { actor: { id: 'ops-1', tenantId: 't1' } }

      const pending = service.pauseQueue('email', context)
      context.actor.id = later
      finish()
      await pending

      expect(events).toHaveLength(1)
      expect(events[0]?.actor).toStrictEqual({ id: 'ops-1', tenantId: 't1' })
    }
  )

  it("records an error that is not the library's own with no code, and passes it on", async () => {
    const { sink, events } = recorder()
    const { service, queues } = build(sink)
    queues.bulkFailed.mockResolvedValue(undefined)

    await expect(service.requeueFailed('email', {}, ACTOR)).rejects.toBeInstanceOf(TypeError)

    expect(events[0]).toMatchObject({ phase: 'failed', errorCode: null })
  })

  it.each([
    ['an undeclared queue', 'nowhere', { isDryRun: true }],
    ['an invalid limit', 'email', { isDryRun: true, limit: 99_999 }],
    ['an invalid cutoff', 'email', { isDryRun: true, olderThan: 'not a date' }]
  ])('records the dry run a call asked for when it is refused for %s', async (_n, name, params) => {
    const { sink, events } = recorder()
    const { service } = build(sink)

    await codeOf(service.requeueFailed(name, params, ACTOR))

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ phase: 'failed', isDryRun: true })
  })

  it('records a refused real run as not a dry run', async () => {
    const { sink, events } = recorder()
    const { service } = build(sink)

    await codeOf(service.discardFailed('email', { limit: 99_999 }, ACTOR))

    expect(events[0]).toMatchObject({ isDryRun: false })
  })

  it('names no queue or job it cannot vouch for', async () => {
    const { sink, events } = recorder()
    const { service } = build(sink)

    await codeOf(service.pauseQueue('x'.repeat(300), ACTOR))
    await codeOf(service.retryJob('email', 'y'.repeat(300), ACTOR))

    expect(events[0]).toMatchObject({ queueName: null })
    expect(events[1]).toMatchObject({ queueName: 'email', jobId: null })
  })

  it('warns, with no actor data, of a call refused for want of an actor', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { service } = build(recorder().sink)

    await codeOf(service.retryJob('email', '7', { actor: { id: '' } }))

    expect(warn.mock.calls).toStrictEqual([
      [
        {
          event: 'QUEUE_ADMIN_ACTOR_REFUSED',
          message: 'An administration action had no usable actor',
          action: 'retry_job',
          queue: 'email',
          code: 'queue.audit_actor_required'
        }
      ]
    ])
    warn.mockRestore()
  })

  it.each([
    ['an undeclared queue', 'nowhere', 'queue.queue_not_found', null],
    ['a read-only queue', 'sms', 'queue.queue_not_actionable', 'sms']
  ])(
    'warns of a call with no usable actor that is refused for %s, with the refusal it got',
    async (_n, name, code, queue) => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const { service } = build(recorder().sink)

      expect(await codeOf(service.pauseQueue(name, { actor: { id: '' } }))).toBe(code)

      expect(warn.mock.calls).toStrictEqual([
        [
          {
            event: 'QUEUE_ADMIN_ACTOR_REFUSED',
            message: 'An administration action had no usable actor',
            action: 'pause',
            ...(queue === null ? {} : { queue }),
            code
          }
        ]
      ])
      warn.mockRestore()
    }
  )

  it('does not warn of a call that has an actor, whatever it was refused for', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { service } = build(recorder().sink)

    await codeOf(service.pauseQueue('nowhere', ACTOR))

    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('records nothing for a call with no usable actor, and still refuses it', async () => {
    const { sink, events } = recorder()
    const { service } = build(sink)

    expect(await codeOf(service.pauseQueue('email', {} as typeof ACTOR))).toBe(
      'queue.audit_actor_required'
    )
    expect(await codeOf(service.pauseQueue('nope', null as unknown as typeof ACTOR))).toBe(
      'queue.queue_not_found'
    )

    expect(await codeOf(service.pauseQueue('nope', { actor: null } as never))).toBe(
      'queue.queue_not_found'
    )
    expect(await codeOf(service.pauseQueue('nope', { actor: 'ops' } as never))).toBe(
      'queue.queue_not_found'
    )
    expect(
      await codeOf(service.pauseQueue('nope', { actor: { id: 'a', tenantId: 3 } } as never))
    ).toBe('queue.queue_not_found')

    expect(events).toHaveLength(0)
  })
})

describe('a sink that does not do its job', () => {
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    warn.mockRestore()
  })

  const sinks: readonly (readonly [string, IQueueAdminAuditSink, string])[] = [
    [
      'throws',
      {
        record: (): void => {
          throw new Error('SECRET-A')
        }
      },
      'failed'
    ],
    ['rejects', { record: () => Promise.reject(new Error('SECRET-A')) }, 'failed'],
    ['never answers', { record: () => new Promise<void>(() => undefined) }, 'expired']
  ]

  it.each(sinks)('one that %s changes nothing the caller sees', async (_n, sink, state) => {
    const { service } = build(sink, 30)

    await expect(service.pauseQueue('email', ACTOR)).resolves.toStrictEqual({
      name: 'email',
      isPaused: true
    })

    expect(warn).toHaveBeenCalledTimes(1)
    expect((warn.mock.calls as unknown[][])[0]?.[0]).toStrictEqual({
      event: 'QUEUE_AUDIT_RECORD_LOST',
      message: 'An audit record was lost',
      action: 'pause',
      state
    })
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET-A')
  })

  it('does not replace the error of a refused action with its own', async () => {
    const { service } = build({ record: () => Promise.reject(new Error('x')) }, 30)

    expect(await codeOf(service.pauseQueue('sms', ACTOR))).toBe('queue.queue_not_actionable')
  })

  it('waits for a sink that answers in time before it returns', async () => {
    let isDone = false
    const { service } = build({
      record: async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 20))
        isDone = true
      }
    })

    await service.pauseQueue('email', ACTOR)

    expect(isDone).toBe(true)
  })
})

describe('the deadline of a call', () => {
  /** The error a service built with these two deadlines throws, if any. */
  function bootError(timeoutMs: number, enqueueTimeoutMs: number): QueueException | undefined {
    const resolved = resolveAdminOptions({
      queues: [{ name: 'email', label: 'E' }],
      timeoutMs,
      audit: { record: () => undefined }
    })
    try {
      new QueueActionsService(resolved, {} as QueueService, { enqueueTimeoutMs })
    } catch (err) {
      return err as QueueException
    }
    return undefined
  }

  it('is refused at boot when it is below the module write bound, and says both', () => {
    const error = bootError(1999, 2000)

    expect(error?.getStatus()).toBe(500)
    expect(error?.getResponse()).toMatchObject({
      error: {
        code: 'queue.admin_timeout_too_short',
        details: { timeoutMs: 1999, enqueueTimeoutMs: 2000 }
      }
    })
  })

  it('is accepted when it equals the module write bound', () => {
    expect(bootError(2000, 2000)).toBeUndefined()
  })
})

describe('the wait for the sink', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  /** A service whose pause takes `actionMs`, over a sink that never answers. */
  function slowAction(actionMs: number): { settled: () => boolean; service: QueueActionsService } {
    const { service, queues } = build({ record: () => new Promise<void>(() => undefined) }, 2000)
    queues.pauseQueue.mockImplementation(
      () => new Promise<void>((resolve) => setTimeout(resolve, actionMs))
    )
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    let isSettled = false
    void service.pauseQueue('email', ACTOR).then(() => {
      isSettled = true
    })
    return { settled: () => isSettled, service }
  }

  it('is what is left of the call deadline, so a slow action and a silent sink end with it', async () => {
    const { settled } = slowAction(1500)

    await jest.advanceTimersByTimeAsync(1999)
    expect(settled()).toBe(false)
    await jest.advanceTimersByTimeAsync(1)

    expect(settled()).toBe(true)
  })

  it('is never shorter than the floor, though the action used the whole deadline', async () => {
    const { settled } = slowAction(1980)

    await jest.advanceTimersByTimeAsync(2078)
    expect(settled()).toBe(false)
    await jest.advanceTimersByTimeAsync(2)

    expect(settled()).toBe(true)
  })

  it('is what is left of the longer deadline a bulk action has, though its work was instant', async () => {
    const { service } = build({ record: () => new Promise<void>(() => undefined) }, 2000)
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    let isSettled = false
    void service.requeueFailed('email', {}, ACTOR).then(() => {
      isSettled = true
    })

    await jest.advanceTimersByTimeAsync(2999)
    expect(isSettled).toBe(false)
    await jest.advanceTimersByTimeAsync(1)

    expect(isSettled).toBe(true)
  })

  it('never exceeds the longest timer delay, though a bulk action adds a second to its deadline', async () => {
    const { service } = build({ record: () => new Promise<void>(() => undefined) }, MAX_TIMER_MS)
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    let isSettled = false
    void service.requeueFailed('email', {}, ACTOR).then(() => {
      isSettled = true
    })

    await jest.advanceTimersByTimeAsync(1000)
    expect(isSettled).toBe(false)
    await jest.advanceTimersByTimeAsync(MAX_TIMER_MS - 1000)

    expect(isSettled).toBe(true)
  })
})

describe('the bound of a bulk action', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('does not expire at once when the call timeout is the longest a timer can wait', async () => {
    const { service, queues } = build({ record: () => undefined }, MAX_TIMER_MS)
    queues.bulkFailed.mockImplementation(() => new Promise<never>(() => undefined))
    let outcome = 'pending'
    void service.requeueFailed('email', {}, ACTOR).then(
      () => (outcome = 'answered'),
      () => (outcome = 'refused')
    )

    await jest.advanceTimersByTimeAsync(1000)
    expect(outcome).toBe('pending')
    await jest.advanceTimersByTimeAsync(MAX_TIMER_MS - 1000)

    expect(outcome).toBe('refused')
  })
})
