/**
 * @fileoverview Unit tests for a read of a queue this process does not hold: it is answered by a
 * queue that is closed afterwards and never cached, so a later `getOrCreateQueue(name, overrides)`
 * still builds the queue the caller asked for. A read of a held queue uses the cached one. `Queue`
 * is mocked.
 * @layer server/services
 */

import { EventEmitter } from 'node:events'
import { QueueService } from './queue.service'
import type { QueueException } from '../errors/queue-exception'
import type { ConnectionResolver } from './connection-resolver.service'
import type { ResolvedQueueOptions } from '../config/resolved-options'

interface Built {
  readonly options: { defaultJobOptions?: { attempts?: number } }
  readonly instance: { readonly close: jest.Mock }
}

const built: Built[] = []

jest.mock('bullmq', () => ({
  QueueKeys: jest.requireActual<{ QueueKeys: unknown }>('bullmq').QueueKeys,
  defaultRepeatStrategy: jest.requireActual<{ defaultRepeatStrategy: unknown }>('bullmq')
    .defaultRepeatStrategy,
  Queue: jest.fn().mockImplementation((_name: string, options: Built['options']) => {
    const instance = Object.assign(new EventEmitter(), {
      isPaused: jest.fn().mockResolvedValue(false),
      getJobCounts: jest.fn().mockResolvedValue({}),
      pause: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(undefined),
      getFailedCount: jest.fn().mockResolvedValue(0),
      getJob: jest.fn().mockResolvedValue(undefined),
      getJobs: jest.fn().mockResolvedValue([]),
      getJobSchedulers: jest.fn().mockResolvedValue([]),
      close: jest.fn().mockResolvedValue(undefined)
    })
    built.push({ options, instance })
    return instance
  })
}))

/** A service over a stub connection whose per-call deadline is `enqueueTimeoutMs`. */
function makeService(
  enqueueTimeoutMs = 10000,
  client: { id: string; options: object; status?: string } = { id: 'client', options: {} }
): QueueService {
  const connection = {
    getClient: jest.fn().mockReturnValue(client),
    awaitReady: jest.fn().mockResolvedValue(undefined)
  } as unknown as ConnectionResolver
  const options: ResolvedQueueOptions = {
    connection: { url: 'redis://localhost:6379' },
    defaultJobOptions: { attempts: 3 },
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

/** The code a rejection carries in its response envelope. */
function codeOf(err: unknown): string {
  return ((err as QueueException).getResponse() as { error: { code: string } }).error.code
}

const READS: readonly (readonly [string, (service: QueueService) => Promise<unknown>])[] = [
  ['isPaused', (service): Promise<unknown> => service.isPaused('email')],
  ['getJobCounts', (service): Promise<unknown> => service.getJobCounts('email')],
  ['getJob', (service): Promise<unknown> => service.getJob('email', '1')],
  ['getJobs', (service): Promise<unknown> => service.getJobs('email', 'waiting')],
  ['getMetrics', (service): Promise<unknown> => service.getMetrics('email')],
  ['getJobSchedulers', (service): Promise<unknown> => service.getJobSchedulers('email')]
]

/** The writes an operator makes, none of which may leave a queue behind for a name nobody holds. */
const WRITES: readonly (readonly [string, (service: QueueService) => Promise<unknown>])[] = [
  ['pauseQueue', (service): Promise<unknown> => service.pauseQueue('email')],
  ['resumeQueue', (service): Promise<unknown> => service.resumeQueue('email')],
  ['retryJob', (service): Promise<unknown> => service.retryJob('email', '1')],
  ['removeJob', (service): Promise<unknown> => service.removeJob('email', '1')],
  [
    'requeueFailed',
    (service): Promise<unknown> =>
      service.bulkFailed('email', 'requeue', { limit: 1, isDryRun: true })
  ],
  [
    'discardFailed',
    (service): Promise<unknown> =>
      service.bulkFailed('email', 'discard', { limit: 1, isDryRun: true })
  ]
]

beforeEach(() => {
  built.length = 0
})

describe('a read of a queue this process does not hold', () => {
  it.each(READS)('%s leaves the later override of the caller in force', async (_name, read) => {
    const service = makeService()

    await read(service)
    service.getOrCreateQueue('email', { defaultJobOptions: { attempts: 8 } })

    expect(service.getCachedQueues().size).toBe(1)
    expect(built.at(-1)?.options.defaultJobOptions?.attempts).toBe(8)
  })

  it.each(READS)('%s caches nothing and closes the queue it opened', async (_name, read) => {
    const service = makeService()

    await read(service)

    expect(service.getCachedQueues().size).toBe(0)
    expect(built).toHaveLength(1)
    expect(built[0]?.instance.close).toHaveBeenCalledTimes(1)
  })

  it('closes the queue it opened when the read rejects, and reports the rejection', async () => {
    const service = makeService()
    const failure = new Error('read failed')
    const queue = jest.requireMock<{ Queue: jest.Mock }>('bullmq').Queue
    queue.mockImplementationOnce(() => {
      const instance = Object.assign(new EventEmitter(), {
        getJobs: jest.fn().mockRejectedValue(failure),
        close: jest.fn().mockResolvedValue(undefined)
      })
      built.push({ options: {}, instance })
      return instance
    })

    const err = await service.getJobs('email', 'waiting').catch((e: unknown) => e)

    expect(err).toBe(failure)
    expect(built[0]?.instance.close).toHaveBeenCalledTimes(1)
  })

  it('reports a read that does not answer in time as CONNECTION_TIMEOUT', async () => {
    const service = makeService(20)
    const pending = new Promise<boolean>(() => {
      // never settles
    })
    const original = jest.requireMock<{ Queue: jest.Mock }>('bullmq').Queue
    original.mockImplementationOnce(() => {
      const instance = Object.assign(new EventEmitter(), {
        isPaused: jest.fn().mockReturnValue(pending),
        close: jest.fn().mockResolvedValue(undefined)
      })
      built.push({ options: {}, instance })
      return instance
    })

    const err = await service.isPaused('email').catch((e: unknown) => e)

    expect(codeOf(err)).toBe('queue.connection_timeout')
  })

  it('still answers when the queue it opened cannot be closed', async () => {
    const service = makeService()
    const original = jest.requireMock<{ Queue: jest.Mock }>('bullmq').Queue
    original.mockImplementationOnce(() => {
      const instance = Object.assign(new EventEmitter(), {
        isPaused: jest.fn().mockResolvedValue(true),
        close: jest.fn().mockRejectedValue(new Error('close failed'))
      })
      built.push({ options: {}, instance })
      return instance
    })

    await expect(service.isPaused('email')).resolves.toBe(true)
  })
})

describe('a write on a queue this process does not hold', () => {
  it.each(WRITES)('%s leaves the later override of the caller in force', async (_name, write) => {
    const service = makeService()

    await write(service)
    service.getOrCreateQueue('email', { defaultJobOptions: { attempts: 8 } })

    expect(service.getCachedQueues().size).toBe(1)
    expect(built.at(-1)?.options.defaultJobOptions?.attempts).toBe(8)
  })

  it.each(WRITES)('%s caches nothing and closes the queue it opened', async (_name, write) => {
    const service = makeService()

    await write(service)

    expect(service.getCachedQueues().size).toBe(0)
    expect(built).toHaveLength(1)
    expect(built[0]?.instance.close).toHaveBeenCalledTimes(1)
  })

  it.each(WRITES)('%s on a held queue uses it and opens no other', async (_name, write) => {
    const service = makeService()
    service.getOrCreateQueue('email')

    await write(service)

    expect(built).toHaveLength(1)
    expect(built[0]?.instance.close).not.toHaveBeenCalled()
  })
})

describe('a read of a queue this process holds', () => {
  it.each(READS)('%s uses the cached queue and opens no other', async (_name, read) => {
    const service = makeService()
    service.getOrCreateQueue('email')

    await read(service)

    expect(built).toHaveLength(1)
    expect(built[0]?.instance.close).not.toHaveBeenCalled()
  })
})

describe('a read of a queue this process used before but does not hold, while Redis is down', () => {
  it.each(READS)('%s is refused at once as offline, with no queue opened', async (_n, read) => {
    const client: { id: string; options: object; status?: string } = { id: 'client', options: {} }
    const service = makeService(10000, client)
    await read(service)
    built.length = 0
    client.status = 'reconnecting'

    const err = await read(service).catch((e: unknown) => e)

    expect(codeOf(err)).toBe('queue.connection_timeout')
    expect((err as QueueException).getResponse()).toMatchObject({
      error: { details: { reason: 'offline' } }
    })
    expect(built).toHaveLength(0)
  })

  it('answers a held queue from that queue while the client is down', async () => {
    const client: { id: string; options: object; status?: string } = { id: 'client', options: {} }
    const service = makeService(10000, client)
    service.getOrCreateQueue('email')
    await service.getJobCounts('email')
    client.status = 'reconnecting'

    await expect(service.getJobCounts('email')).resolves.toBeDefined()
    expect(built).toHaveLength(1)
  })

  it('still opens a queue for a read once the client is ready again', async () => {
    const client: { id: string; options: object; status?: string } = { id: 'client', options: {} }
    const service = makeService(10000, client)
    await service.getJobCounts('email')
    client.status = 'reconnecting'
    await service.getJobCounts('email').catch(() => undefined)
    client.status = 'ready'
    built.length = 0

    await service.getJobCounts('email')

    expect(built).toHaveLength(1)
  })
})
