/**
 * @fileoverview Unit tests for a read of the inspection service that answers after the deadline of
 * its call: the reads that would follow it are never started, whichever method made them.
 * @layer admin/services
 */

import type { ConnectionResolver, QueueService, WorkerRegistry } from '@bymax-one/nest-queue'
import type { QueueException } from '@bymax-one/nest-queue'
import { resolveAdminOptions } from '../config/resolve-admin-options'
import { QueueInspectionService } from './queue-inspection.service'

const COUNTS = {
  waiting: 5,
  active: 1,
  delayed: 0,
  prioritized: 0,
  'waiting-children': 0,
  completed: 7,
  failed: 60,
  paused: 0
}

/** A stand-in job whose state read is observable. */
function job(
  id: number
): { id: string; name: string; getState: jest.Mock } & Record<string, unknown> {
  return {
    id: String(id),
    name: 'send',
    attemptsMade: 0,
    timestamp: 1000 + id,
    progress: 0,
    data: {},
    opts: {},
    getState: jest.fn().mockResolvedValue('failed')
  }
}

/** A service over a stand-in `QueueService` whose reads each answer at once. */
function build(timeoutMs: number): {
  service: QueueInspectionService
  queues: Record<'getJobCounts' | 'getJob' | 'getJobs' | 'getJobSchedulers', jest.Mock>
} {
  const queues = {
    getJobCounts: jest.fn().mockResolvedValue(COUNTS),
    getJob: jest.fn().mockResolvedValue(job(1)),
    getJobs: jest.fn().mockResolvedValue([]),
    getJobSchedulers: jest.fn().mockResolvedValue([])
  }
  const service = new QueueInspectionService(
    resolveAdminOptions({ queues: [{ name: 'email', label: 'E-mail' }], timeoutMs }),
    queues as unknown as QueueService,
    { getAll: jest.fn().mockReturnValue(new Map()) } as unknown as WorkerRegistry,
    { getMode: jest.fn().mockReturnValue('mode-b-owned') } as unknown as ConnectionResolver,
    {
      prefix: 'bull',
      flows: { enabled: true },
      metrics: { enabled: false },
      enqueueTimeoutMs: Math.min(5000, timeoutMs)
    }
  )
  return { service, queues }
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

/**
 * The code a rejected call carries, with the clock moved past the deadline (20 ms) and past the
 * late answer (60 ms) in the order the timers fall due. The clock is faked, so the order does not
 * depend on how busy the machine is.
 */
async function codeAfterDeadline(run: Promise<unknown>): Promise<string> {
  const code = codeOf(run)
  await jest.advanceTimersByTimeAsync(100)
  return code
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
})

afterEach(() => {
  jest.useRealTimers()
})

/** Resolves after `ms`, with `value`. */
function later<T>(ms: number, value: T): Promise<T> {
  return new Promise<T>((resolve) => {
    setTimeout(() => {
      resolve(value)
    }, ms)
  })
}

describe('a read that answers after the deadline starts no read after it', () => {
  it('listJobs: the window of jobs is not read', async () => {
    const { service, queues } = build(20)
    queues.getJobCounts.mockImplementation(() => later(60, COUNTS))

    const code = await codeAfterDeadline(service.listJobs('email', { state: 'failed', limit: 10 }))

    expect(code).toBe('queue.connection_timeout')
    expect(queues.getJobs).not.toHaveBeenCalled()
  })

  it('getJob: the state of the job is not read', async () => {
    const { service, queues } = build(20)
    const found = job(1)
    queues.getJob.mockImplementation(() => later(60, found))

    const code = await codeAfterDeadline(service.getJob('email', '1'))

    expect(code).toBe('queue.connection_timeout')
    expect(found.getState).not.toHaveBeenCalled()
  })

  it('listSchedulers: the finished jobs are not read', async () => {
    const { service, queues } = build(20)
    queues.getJobSchedulers.mockImplementation(() =>
      later(60, [{ key: 's', id: 's', name: 'n', pattern: '* * * * *', next: 1 }])
    )

    const code = await codeAfterDeadline(service.listSchedulers('email'))

    expect(code).toBe('queue.connection_timeout')
    expect(queues.getJobs).not.toHaveBeenCalled()
  })

  it('listSchedulers: the failed jobs are not read when the deadline passes during the completed ones', async () => {
    const { service, queues } = build(20)
    queues.getJobSchedulers.mockResolvedValue([
      { key: 's', id: 's', name: 'n', pattern: '* * * * *', next: 1 }
    ])
    queues.getJobs.mockImplementation(() => later(60, []))

    const code = await codeAfterDeadline(service.listSchedulers('email'))

    expect(code).toBe('queue.connection_timeout')
    expect(queues.getJobs).toHaveBeenCalledTimes(1)
  })
})
