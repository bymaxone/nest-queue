/**
 * @fileoverview Unit tests for `QueueInspectionService.getJob` over a stand-in `QueueService`: a job
 * is described without its payload, and a job BullMQ no longer holds is not found.
 * @layer admin/services
 */

import type { QueueException } from '@bymax-one/nest-queue'
import type { ConnectionResolver, QueueService, WorkerRegistry } from '@bymax-one/nest-queue'
import { resolveAdminOptions } from '../config/resolve-admin-options'
import { QueueInspectionService } from './queue-inspection.service'

/** A stand-in job; every content field holds a marker. */
function job(id: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: String(id),
    name: 'send',
    attemptsMade: 3,
    timestamp: 1000 + id,
    failedReason: 'boom',
    stacktrace: ['Error: boom\n at x'],
    progress: 0,
    data: { email: 'MARKER_DATA' },
    returnvalue: 'MARKER_RETURN',
    opts: { attempts: 3, metadata: 'MARKER_OPTS' },
    getState: jest.fn().mockResolvedValue('failed'),
    ...extra
  }
}

/** A service over a stand-in `QueueService` whose `getJob` finds a failed job. */
function build(): { service: QueueInspectionService; queues: { getJob: jest.Mock } } {
  const queues = { getJob: jest.fn().mockResolvedValue(job(1)) }
  const service = new QueueInspectionService(
    resolveAdminOptions({ queues: [{ name: 'email', label: 'E-mail' }] }),
    queues as unknown as QueueService,
    { getAll: jest.fn().mockReturnValue(new Map()) } as unknown as WorkerRegistry,
    { getMode: jest.fn().mockReturnValue('mode-b-owned') } as unknown as ConnectionResolver,
    {
      prefix: 'bull',
      flows: { enabled: true },
      metrics: { enabled: false },
      enqueueTimeoutMs: 5000
    }
  )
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

/** The details a rejected call carries in its response envelope. */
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

describe('getJob', () => {
  it('describes the job and its payload without returning either', async () => {
    const { service } = build()

    const found = await service.getJob('email', '1')

    expect(found).toMatchObject({
      id: '1',
      state: 'failed',
      payload: { keyNames: ['email'], isKeyListTruncated: false },
      stackTraces: [['Error: boom', ' at x']]
    })
    expect(JSON.stringify(found)).not.toContain('MARKER')
  })

  it('reports a state BullMQ cannot name as unknown', async () => {
    const { service, queues } = build()
    queues.getJob.mockResolvedValue(job(1, { getState: jest.fn().mockResolvedValue('gone') }))

    expect((await service.getJob('email', '1')).state).toBe('unknown')
  })

  it('reports a job that left between the lookup and the state read as not found', async () => {
    const { service, queues } = build()
    queues.getJob.mockResolvedValue(job(1, { getState: jest.fn().mockResolvedValue('unknown') }))

    expect(await failure(service.getJob('email', '1'))).toStrictEqual({
      code: 'queue.job_not_found',
      status: 404
    })
    expect(await detailsOf(service.getJob('email', '1'))).toStrictEqual({ queueName: 'email' })
  })

  it('reports a job that does not exist as not found', async () => {
    const { service, queues } = build()
    queues.getJob.mockResolvedValue(null)

    expect(await failure(service.getJob('email', '9'))).toStrictEqual({
      code: 'queue.job_not_found',
      status: 404
    })
  })

  it('reports a failed state read as unavailable, without its text', async () => {
    const { service, queues } = build()
    queues.getJob.mockResolvedValue(
      job(1, { getState: jest.fn().mockRejectedValue(new Error('x')) })
    )

    expect((await failure(service.getJob('email', '1'))).code).toBe('queue.connection_timeout')
  })

  it.each([undefined, 7, '', 'x'.repeat(256)])('refuses the job id %p', async (id) => {
    const { service, queues } = build()

    expect(await failure(service.getJob('email', id as string))).toStrictEqual({
      code: 'queue.invalid_query',
      status: 400
    })
    expect(queues.getJob).not.toHaveBeenCalled()
  })

  /** An ill-formed id is a bad request like every other refused input, not a configuration fault. */
  it('refuses a job id holding a lone surrogate as an invalid query', async () => {
    const { service, queues } = build()

    expect(await failure(service.getJob('email', 'a\uD800b'))).toMatchObject({
      code: 'queue.invalid_query',
      status: 400
    })
    expect(queues.getJob).not.toHaveBeenCalled()
  })
})
