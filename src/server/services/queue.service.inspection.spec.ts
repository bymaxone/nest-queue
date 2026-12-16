/**
 * @fileoverview Unit tests for the two reads an inspection surface needs: `isPaused` and
 * `getJobCounts`. They run under the same deadline and error mapping as every other call, and a
 * name that is not well-formed is refused before a queue is opened. `Queue` is mocked.
 * @layer server/services
 */

import { EventEmitter } from 'node:events'
import { QueueService } from './queue.service'
import type { QueueException } from '../errors/queue-exception'
import type { ConnectionResolver } from './connection-resolver.service'
import type { ResolvedQueueOptions } from '../config/resolved-options'

const queues: {
  isPaused: jest.Mock
  getJobCounts: jest.Mock
  zscore: jest.Mock
  getBackend: jest.Mock
}[] = []

jest.mock('bullmq', () => ({
  QueueKeys: jest.requireActual<{ QueueKeys: unknown }>('bullmq').QueueKeys,
  defaultRepeatStrategy: jest.requireActual<{ defaultRepeatStrategy: unknown }>('bullmq')
    .defaultRepeatStrategy,
  Queue: jest.fn().mockImplementation(() => {
    const zscore = jest.fn().mockResolvedValue(null)
    const instance = Object.assign(new EventEmitter(), {
      isPaused: jest.fn().mockResolvedValue(false),
      getJobCounts: jest.fn().mockResolvedValue({}),
      zscore,
      toKey: (type: string) => `bull:q:${type}`,
      getBackend: jest.fn(() => ({ client: Promise.resolve({ zscore }) })),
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

/** The operation a rejection names in its response details. */
function operationOf(err: unknown): unknown {
  return ((err as QueueException).getResponse() as { error: { details: { operation: unknown } } })
    .error.details.operation
}

/** The code a rejection carries in its response envelope. */
function codeOf(err: unknown): string {
  return ((err as QueueException).getResponse() as { error: { code: string } }).error.code
}

beforeEach(() => {
  queues.length = 0
})

describe('QueueService.isPaused', () => {
  it.each([true, false])('reports what the queue says (%s)', async (paused) => {
    const service = makeService()
    service.getOrCreateQueue('email')
    queues[0]?.isPaused.mockResolvedValue(paused)

    await expect(service.isPaused('email')).resolves.toBe(paused)
  })

  it('reports a Redis that does not answer in time as CONNECTION_TIMEOUT', async () => {
    const service = makeService(20)
    service.getOrCreateQueue('email')
    queues[0]?.isPaused.mockReturnValue(
      new Promise<boolean>(() => {
        // never settles
      })
    )

    const err = await service.isPaused('email').catch((e: unknown) => e)

    expect(codeOf(err)).toBe('queue.connection_timeout')
    expect(operationOf(err)).toBe('isPaused')
  })

  it('refuses an ill-formed name before a queue is opened', async () => {
    const service = makeService()

    const err = await service.isPaused('bad\ud800').catch((e: unknown) => e)

    expect(codeOf(err)).toBe('queue.invalid_options')
    expect(queues).toHaveLength(0)
  })
})

describe('QueueService.getJobCounts', () => {
  it('asks for all eight states and returns them by name', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    const counts = {
      waiting: 1,
      active: 2,
      delayed: 3,
      prioritized: 4,
      'waiting-children': 5,
      completed: 6,
      failed: 7,
      paused: 8
    }
    queues[0]?.getJobCounts.mockResolvedValue({ ...counts, unrelated: 99 })

    await expect(service.getJobCounts('email')).resolves.toStrictEqual(counts)
    expect(queues[0]?.getJobCounts).toHaveBeenCalledWith(
      'waiting',
      'active',
      'delayed',
      'prioritized',
      'waiting-children',
      'completed',
      'failed',
      'paused'
    )
  })

  it('counts a state Redis did not report as zero', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    queues[0]?.getJobCounts.mockResolvedValue({ waiting: 4 })

    const counts = await service.getJobCounts('email')

    expect(counts.waiting).toBe(4)
    expect(counts.paused).toBe(0)
    expect(Object.keys(counts)).toHaveLength(8)
  })

  it('reports a Redis that does not answer in time as CONNECTION_TIMEOUT', async () => {
    const service = makeService(20)
    service.getOrCreateQueue('email')
    queues[0]?.getJobCounts.mockReturnValue(
      new Promise<Record<string, number>>(() => {
        // never settles
      })
    )

    const err = await service.getJobCounts('email').catch((e: unknown) => e)

    expect(codeOf(err)).toBe('queue.connection_timeout')
    expect(operationOf(err)).toBe('getJobCounts')
  })
})

describe('QueueService.getDelayedRunAt', () => {
  it('reads each id from the delayed set and returns the time above the sequence bits', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    queues[0]?.zscore.mockImplementation((_key: string, id: string) =>
      Promise.resolve(id === '1' ? String(1_700_000_000_000 * 4096 + 5) : null)
    )

    const due = await service.getDelayedRunAt('email', ['1', '2'])

    expect([...due]).toStrictEqual([['1', 1_700_000_000_000]])
    expect(queues[0]?.zscore).toHaveBeenCalledWith('bull:q:delayed', '1')
    expect(queues[0]?.zscore).toHaveBeenCalledWith('bull:q:delayed', '2')
  })

  it('leaves out a score that is not a number', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    queues[0]?.zscore.mockResolvedValue('not-a-score')

    await expect(service.getDelayedRunAt('email', ['1'])).resolves.toStrictEqual(new Map())
  })

  it('asks nothing when it is given no id', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')

    await expect(service.getDelayedRunAt('email', [])).resolves.toStrictEqual(new Map())
    expect(queues[0]?.getBackend).not.toHaveBeenCalled()
    expect(queues[0]?.zscore).not.toHaveBeenCalled()
  })

  it('reports a Redis that does not answer in time as CONNECTION_TIMEOUT', async () => {
    const service = makeService(20)
    service.getOrCreateQueue('email')
    queues[0]?.zscore.mockReturnValue(new Promise<string>(() => undefined))

    const err = await service.getDelayedRunAt('email', ['1']).catch((e: unknown) => e)

    expect(codeOf(err)).toBe('queue.connection_timeout')
    expect(operationOf(err)).toBe('getDelayedRunAt')
  })
})
