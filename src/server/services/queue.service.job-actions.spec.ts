/**
 * @fileoverview Unit tests for the two writes an administration surface needs on one job: `retryJob`
 * and `removeJob`. Each looks the job up and checks its state inside the one call that runs under
 * the per-call deadline, reports a job that is gone or in the wrong state as an answer rather than a
 * failure, and never lets BullMQ take a flow's children along. `Queue` is mocked.
 * @layer server/services
 */

import { EventEmitter } from 'node:events'
import { QueueService } from './queue.service'
import type { QueueException } from '../errors/queue-exception'
import type { ConnectionResolver } from './connection-resolver.service'
import type { ResolvedQueueOptions } from '../config/resolved-options'

const queues: { getJob: jest.Mock }[] = []

jest.mock('bullmq', () => ({
  QueueKeys: jest.requireActual<{ QueueKeys: unknown }>('bullmq').QueueKeys,
  defaultRepeatStrategy: jest.requireActual<{ defaultRepeatStrategy: unknown }>('bullmq')
    .defaultRepeatStrategy,
  Queue: jest.fn().mockImplementation(() => {
    const instance = Object.assign(new EventEmitter(), {
      getJob: jest.fn().mockResolvedValue(undefined),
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

/** A stand-in job in `state`. */
function jobIn(state: string): { getState: jest.Mock; retry: jest.Mock; remove: jest.Mock } {
  return {
    getState: jest.fn().mockResolvedValue(state),
    retry: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn().mockResolvedValue(undefined)
  }
}

/** The details a rejection carries in its response envelope. */
function detailsOf(err: unknown): Record<string, unknown> {
  return ((err as QueueException).getResponse() as { error: { details: Record<string, unknown> } })
    .error.details
}

/** The code a rejection carries in its response envelope. */
function codeOf(err: unknown): string {
  return ((err as QueueException).getResponse() as { error: { code: string } }).error.code
}

beforeEach(() => {
  queues.length = 0
})

describe('QueueService.retryJob', () => {
  it('moves a failed job back to waiting and says so', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    const job = jobIn('failed')
    queues[0]?.getJob.mockResolvedValue(job)

    await expect(service.retryJob('email', '7')).resolves.toBe('retried')

    expect(queues[0]?.getJob).toHaveBeenCalledWith('7')
    expect(job.retry).toHaveBeenCalledWith('failed')
  })

  it.each(['completed', 'active', 'delayed', 'waiting'])(
    'leaves a job that is %s untouched and says it is not failed',
    async (state) => {
      const service = makeService()
      service.getOrCreateQueue('email')
      const job = jobIn(state)
      queues[0]?.getJob.mockResolvedValue(job)

      await expect(service.retryJob('email', '7')).resolves.toBe('not-failed')

      expect(job.retry).not.toHaveBeenCalled()
    }
  )

  it('says a job BullMQ no longer knows is missing, and retries nothing', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    const job = jobIn('unknown')
    queues[0]?.getJob.mockResolvedValue(job)

    await expect(service.retryJob('email', '7')).resolves.toBe('missing')

    expect(job.retry).not.toHaveBeenCalled()
  })

  it('says a job that does not exist is missing, and retries nothing', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')

    await expect(service.retryJob('email', '7')).resolves.toBe('missing')
  })

  it('reports a job that left the failed state between the check and the retry as not failed', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    const job = jobIn('failed')
    job.getState.mockResolvedValueOnce('failed').mockResolvedValueOnce('waiting')
    job.retry.mockRejectedValue(new Error('refused by Redis'))
    queues[0]?.getJob.mockResolvedValue(job)

    await expect(service.retryJob('email', '7')).resolves.toBe('not-failed')
  })

  it('rethrows the failure when the state cannot be read again', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    const job = jobIn('failed')
    job.getState.mockResolvedValueOnce('failed').mockRejectedValueOnce(new Error('second read'))
    job.retry.mockRejectedValue(new Error('connection lost'))
    queues[0]?.getJob.mockResolvedValue(job)

    await expect(service.retryJob('email', '7')).rejects.toThrow('connection lost')
  })

  it('does not hide a failure of Redis behind the not-failed answer', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    const job = jobIn('failed')
    job.retry.mockRejectedValue(new Error('connection lost'))
    queues[0]?.getJob.mockResolvedValue(job)

    await expect(service.retryJob('email', '7')).rejects.toThrow('connection lost')
  })

  it('refuses a reserved job id as a job that is missing, before it reads', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')

    await expect(service.retryJob('email', 'stalled-check')).resolves.toBe('missing')

    expect(queues[0]?.getJob).not.toHaveBeenCalled()
  })

  it('refuses a name or an id that is not well-formed before it opens a queue', async () => {
    const service = makeService()

    await expect(service.retryJob('bad\ud800', '7')).rejects.toBeDefined()
    await expect(service.retryJob('email', 'bad\ud800')).rejects.toBeDefined()
    expect(
      detailsOf(await service.retryJob('email', 'bad\ud800').catch((err: unknown) => err))
    ).toMatchObject({ reason: 'jobId must be well-formed UTF-16' })

    expect(queues).toHaveLength(0)
  })

  it('reports a Redis that does not answer as the connection timeout', async () => {
    const service = makeService(20)
    service.getOrCreateQueue('email')
    queues[0]?.getJob.mockReturnValue(new Promise(() => undefined))

    const failure = await service.retryJob('email', '7').catch((err: unknown) => err)

    expect(codeOf(failure)).toBe('queue.connection_timeout')
    expect(detailsOf(failure)).toMatchObject({ operation: 'retryJob' })
  })
})

describe('QueueService.removeJob', () => {
  it.each(['failed', 'completed', 'delayed', 'waiting', 'prioritized'])(
    'removes a %s job without its flow children and says so',
    async (state) => {
      const service = makeService()
      service.getOrCreateQueue('email')
      const job = jobIn(state)
      queues[0]?.getJob.mockResolvedValue(job)

      await expect(service.removeJob('email', '7')).resolves.toBe('removed')

      expect(job.remove).toHaveBeenCalledWith({ removeChildren: false })
    }
  )

  it.each(['active', 'waiting-children'])(
    'leaves a job that is %s untouched and says it cannot be removed',
    async (state) => {
      const service = makeService()
      service.getOrCreateQueue('email')
      const job = jobIn(state)
      queues[0]?.getJob.mockResolvedValue(job)

      await expect(service.removeJob('email', '7')).resolves.toBe('not-removable')

      expect(job.remove).not.toHaveBeenCalled()
    }
  )

  it('says a job BullMQ no longer knows is missing, and removes nothing', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    const job = jobIn('unknown')
    queues[0]?.getJob.mockResolvedValue(job)

    await expect(service.removeJob('email', '7')).resolves.toBe('missing')

    expect(job.remove).not.toHaveBeenCalled()
  })

  it('says a job that does not exist is missing', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')

    await expect(service.removeJob('email', '7')).resolves.toBe('missing')
  })

  it('reports a job that became active between the check and the removal as not removable', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    const job = jobIn('waiting')
    job.getState.mockResolvedValueOnce('waiting').mockResolvedValueOnce('active')
    job.remove.mockRejectedValue(new Error('refused by Redis'))
    queues[0]?.getJob.mockResolvedValue(job)

    await expect(service.removeJob('email', '7')).resolves.toBe('not-removable')
  })

  it('rethrows the failure when the state cannot be read again', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    const job = jobIn('waiting')
    job.getState.mockResolvedValueOnce('waiting').mockRejectedValueOnce(new Error('second read'))
    job.remove.mockRejectedValue(new Error('connection lost'))
    queues[0]?.getJob.mockResolvedValue(job)

    await expect(service.removeJob('email', '7')).rejects.toThrow('connection lost')
  })

  it('does not hide a failure of Redis behind the not-removable answer', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')
    const job = jobIn('waiting')
    job.remove.mockRejectedValue(new Error('connection lost'))
    queues[0]?.getJob.mockResolvedValue(job)

    await expect(service.removeJob('email', '7')).rejects.toThrow('connection lost')
  })

  it('refuses a reserved job id as a job that is missing, before it reads', async () => {
    const service = makeService()
    service.getOrCreateQueue('email')

    await expect(service.removeJob('email', 'stalled-check')).resolves.toBe('missing')

    expect(queues[0]?.getJob).not.toHaveBeenCalled()
  })

  it('reports a Redis that does not answer as the connection timeout, naming the call', async () => {
    const service = makeService(20)
    service.getOrCreateQueue('email')
    queues[0]?.getJob.mockReturnValue(new Promise(() => undefined))

    const failure = await service.removeJob('email', '7').catch((err: unknown) => err)

    expect(codeOf(failure)).toBe('queue.connection_timeout')
    expect(detailsOf(failure)).toMatchObject({ operation: 'removeJob' })
  })

  it('refuses a name or an id that is not well-formed before it opens a queue', async () => {
    const service = makeService()

    await expect(service.removeJob('bad\ud800', '7')).rejects.toBeDefined()
    await expect(service.removeJob('email', 'bad\ud800')).rejects.toBeDefined()
    expect(
      detailsOf(await service.removeJob('email', 'bad\ud800').catch((err: unknown) => err))
    ).toMatchObject({ reason: 'jobId must be well-formed UTF-16' })

    expect(queues).toHaveLength(0)
  })
})

/** Resolves `value` after `ms` milliseconds. */
function after<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve(value)
    }, ms)
  })
}

describe.each([
  ['retryJob', 'failed', 'retry'],
  ['removeJob', 'completed', 'remove']
] as const)('QueueService.%s after its deadline', (method, state, write) => {
  // The deadline and the late answer run on one faked clock, so the order they fall due in is fixed.
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('starts no write when the job lookup answers after the deadline', async () => {
    const service = makeService(20)
    service.getOrCreateQueue('email')
    const job = jobIn(state)
    queues[0]?.getJob.mockReturnValue(after(60, job))

    const pending = service[method]('email', '7').catch((err: unknown) => err)
    await jest.advanceTimersByTimeAsync(100)
    const failure = await pending

    expect(codeOf(failure)).toBe('queue.connection_timeout')
    expect(job[write]).not.toHaveBeenCalled()
  })

  it('starts no write when the state read answers after the deadline', async () => {
    const service = makeService(20)
    service.getOrCreateQueue('email')
    const job = jobIn(state)
    job.getState.mockReturnValue(after(60, state))
    queues[0]?.getJob.mockResolvedValue(job)

    const pending = service[method]('email', '7').catch((err: unknown) => err)
    await jest.advanceTimersByTimeAsync(100)
    const failure = await pending

    expect(codeOf(failure)).toBe('queue.connection_timeout')
    expect(job[write]).not.toHaveBeenCalled()
  })
})
