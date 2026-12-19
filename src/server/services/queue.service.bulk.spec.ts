/**
 * @fileoverview Unit tests for `bulkFailed` under the real per-call deadline: a slow backend that
 * lets some jobs move ends the batch with what was done and no error, while a deadline that passes
 * before the first write is the caller's timeout and starts no write. `Queue` is mocked.
 * @layer server/services
 */

import { EventEmitter } from 'node:events'
import { QueueService } from './queue.service'
import type { QueueException } from '../errors/queue-exception'
import type { ConnectionResolver } from './connection-resolver.service'
import type { ResolvedQueueOptions } from '../config/resolved-options'

interface FakeQueue {
  getJobs: jest.Mock
  getFailedCount: jest.Mock
  clean: jest.Mock
}
const queues: FakeQueue[] = []

jest.mock('bullmq', () => ({
  QueueKeys: jest.requireActual<{ QueueKeys: unknown }>('bullmq').QueueKeys,
  defaultRepeatStrategy: jest.requireActual<{ defaultRepeatStrategy: unknown }>('bullmq')
    .defaultRepeatStrategy,
  Queue: jest.fn().mockImplementation(() => {
    const instance = Object.assign(new EventEmitter(), {
      getJobs: jest.fn().mockResolvedValue([]),
      getFailedCount: jest.fn().mockResolvedValue(0),
      clean: jest.fn().mockResolvedValue([]),
      close: jest.fn().mockResolvedValue(undefined)
    })
    queues.push(instance)
    return instance
  })
}))

/** A service over a stub connection whose per-call deadline is `enqueueTimeoutMs`. */
function makeService(enqueueTimeoutMs = 10000): QueueService {
  const connection = {
    getClient: jest.fn().mockReturnValue({ id: 'client', options: {} }),
    awaitReady: jest.fn().mockResolvedValue(undefined)
  } as unknown as ConnectionResolver
  const options: ResolvedQueueOptions = {
    connection: { url: 'redis://localhost:6379' },
    defaultJobOptions: {},
    prefix: 'bull',
    queueOptions: {},
    flows: { enabled: false },
    metrics: { enabled: false, cacheTtlMs: 5000, collectTimeoutMs: 1000 },
    shutdown: { drainTimeoutMs: 30000, drainOnShutdown: false },
    connectionReadyTimeoutMs: 10000,
    commandTimeoutMs: 5000,
    enqueueTimeoutMs
  }
  return new QueueService(connection, options)
}

/** `count` failed jobs, each of whose retry takes `ms` milliseconds. */
function slowJobs(count: number, ms: number): { retry: jest.Mock; getState: jest.Mock }[] {
  return Array.from({ length: count }, (_, index) => ({
    finishedOn: index,
    getState: jest.fn().mockResolvedValue('failed'),
    retry: jest.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms)
        })
    )
  }))
}

/** The code a rejection carries in its response envelope. */
function codeOf(err: unknown): string {
  return ((err as QueueException).getResponse() as { error: { code: string } }).error.code
}

/** A promise that settles with `value` after `ms` milliseconds. */
function later<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve(value)
    }, ms)
  })
}

/**
 * Awaits `run` with the clock moved on until every timer has fallen due, in the order of their due
 * times. The clock is faked (`Date.now` included), so the deadline, the retries and the late
 * answers of a test run on one clock and the order they fall due in is fixed, not a race.
 */
async function driven<T>(run: Promise<T>): Promise<T> {
  const settled = run.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  )
  await jest.advanceTimersByTimeAsync(1000)
  const result = await settled
  if (result.ok) return result.value
  throw result.error
}

beforeEach(() => {
  queues.length = 0
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
})

afterEach(() => {
  jest.useRealTimers()
})

describe('QueueService.bulkFailed', () => {
  it('ends a batch the deadline cut short with what was done, and no error', async () => {
    const service = makeService(120)
    service.getOrCreateQueue('email')
    const jobs = slowJobs(51, 15)
    queues[0]?.getJobs.mockResolvedValue(jobs)
    queues[0]?.getFailedCount.mockResolvedValueOnce(51).mockResolvedValueOnce(40)

    const outcome = await driven(
      service.bulkFailed('email', 'requeue', { limit: 50, isDryRun: false })
    )

    const started = jobs.filter((job) => job.retry.mock.calls.length > 0).length
    expect(outcome.affected).toBeGreaterThan(0)
    expect(outcome.affected).toBeLessThanOrEqual(started)
    expect(outcome.affected).toBeLessThan(50)
    expect(outcome.isComplete).toBe(false)
  })

  it('answers a failed count that outlasts the deadline with the estimate, not a timeout', async () => {
    const service = makeService(80)
    service.getOrCreateQueue('email')
    queues[0]?.getJobs.mockResolvedValue(slowJobs(2, 1))
    queues[0]?.getFailedCount.mockResolvedValueOnce(2).mockImplementationOnce(() => later(300, 0))

    const outcome = await driven(
      service.bulkFailed('email', 'requeue', { limit: 2, isDryRun: false })
    )

    expect(outcome).toStrictEqual({
      affected: 2,
      remaining: 0,
      isComplete: true,
      isOutcomeKnown: true
    })
  })

  it('ends a batch whose next retry outlasts the deadline once a job has moved', async () => {
    const service = makeService(80)
    service.getOrCreateQueue('email')
    const [fast, slow] = [slowJobs(1, 1)[0], slowJobs(1, 300)[0]]
    queues[0]?.getJobs.mockResolvedValue([fast, slow])
    queues[0]?.getFailedCount.mockResolvedValueOnce(2).mockResolvedValueOnce(1)

    const outcome = await driven(
      service.bulkFailed('email', 'requeue', { limit: 2, isDryRun: false })
    )

    expect(outcome).toStrictEqual({
      affected: 1,
      remaining: 1,
      isComplete: false,
      isOutcomeKnown: false
    })
  })

  it('answers a discard whose completeness read outlasts the deadline as not complete', async () => {
    const service = makeService(80)
    service.getOrCreateQueue('email')
    const ids = Array.from({ length: 500 }, (_, index) => String(index))
    queues[0]?.getFailedCount.mockResolvedValueOnce(900).mockResolvedValueOnce(400)
    queues[0]?.clean.mockResolvedValueOnce(ids)
    queues[0]?.getJobs.mockImplementation(() => later(300, []))

    const outcome = await driven(
      service.bulkFailed('email', 'discard', { limit: 500, isDryRun: false })
    )

    expect(outcome).toStrictEqual({
      affected: 500,
      remaining: 400,
      isComplete: false,
      isOutcomeKnown: true
    })
  })

  it('answers a discard whose completeness read fails as not complete', async () => {
    const service = makeService(80)
    service.getOrCreateQueue('email')
    const ids = Array.from({ length: 500 }, (_, index) => String(index))
    queues[0]?.getFailedCount.mockResolvedValueOnce(900).mockResolvedValueOnce(400)
    queues[0]?.clean.mockResolvedValueOnce(ids)
    queues[0]?.getJobs.mockRejectedValue(new Error('redis down'))

    const outcome = await driven(
      service.bulkFailed('email', 'discard', { limit: 500, isDryRun: false })
    )

    expect(outcome).toStrictEqual({
      affected: 500,
      remaining: 400,
      isComplete: false,
      isOutcomeKnown: true
    })
  })

  it('ends a discard whose next chunk outlasts the deadline once a chunk has gone', async () => {
    const service = makeService(80)
    service.getOrCreateQueue('email')
    const ids = Array.from({ length: 500 }, (_, index) => String(index))
    queues[0]?.getFailedCount.mockResolvedValueOnce(900).mockResolvedValueOnce(400)
    queues[0]?.clean.mockResolvedValueOnce(ids).mockImplementationOnce(() => later(300, ids))

    const outcome = await driven(
      service.bulkFailed('email', 'discard', { limit: 900, isDryRun: false })
    )

    expect(outcome).toStrictEqual({
      affected: 500,
      remaining: 400,
      isComplete: false,
      isOutcomeKnown: false
    })
  })

  it('answers a deadline that passes before the first write as the connection timeout, with no write', async () => {
    const service = makeService(30)
    service.getOrCreateQueue('email')
    const jobs = slowJobs(3, 1)
    queues[0]?.getJobs.mockResolvedValue(jobs)
    queues[0]?.getFailedCount.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve(3)
          }, 80)
        })
    )

    const failed = await driven(
      service.bulkFailed('email', 'requeue', { limit: 3, isDryRun: false })
    ).catch((err: unknown) => err)

    expect(codeOf(failed)).toBe('queue.connection_timeout')
    expect(jobs.some((job) => job.retry.mock.calls.length > 0)).toBe(false)
  })

  it.each(['requeue', 'discard'] as const)(
    'names the %s call in the timeout of a deadline that passes before the first write',
    async (kind) => {
      const service = makeService(30)
      service.getOrCreateQueue('email')
      queues[0]?.getFailedCount.mockImplementation(() => later(120, 3))

      const failed = await driven(
        service.bulkFailed('email', kind, { limit: 3, isDryRun: false })
      ).catch((err: unknown) => err)

      const { error } = (failed as QueueException).getResponse() as {
        error: { details: { operation: string } }
      }
      expect(error.details.operation).toBe(`${kind}Failed`)
    }
  )

  it('raises a failure of Redis before the first write as it was raised', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    queues[0]?.getFailedCount.mockRejectedValue(new Error('down'))

    await expect(
      driven(service.bulkFailed('email', 'discard', { limit: 3, isDryRun: false }))
    ).rejects.toThrow('down')
  })
})
