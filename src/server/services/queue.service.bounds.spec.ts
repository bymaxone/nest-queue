/**
 * @fileoverview Unit tests for the exact error contents and boundaries of the bounded
 * `QueueService` calls: the enqueue deadline, the bulk wrapper and the `getJobs` window. BullMQ's
 * `Queue` is mocked.
 * @layer server/services
 */

import { EventEmitter } from 'node:events'
import type { Job } from 'bullmq'
import { QueueService } from './queue.service'
import { QueueException } from '../errors/queue-exception'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'
import type { ConnectionResolver } from './connection-resolver.service'
import type { ResolvedQueueOptions } from '../config/resolved-options'

/** The mocked Queue instances, in creation order. */
const queues: { add: jest.Mock; addBulk: jest.Mock; getJobs: jest.Mock }[] = []

jest.mock('bullmq', () => ({
  QueueKeys: jest.requireActual<{ QueueKeys: unknown }>('bullmq').QueueKeys,
  defaultRepeatStrategy: jest.requireActual<{ defaultRepeatStrategy: unknown }>('bullmq')
    .defaultRepeatStrategy,
  Queue: jest.fn().mockImplementation(() => {
    const instance = Object.assign(new EventEmitter(), {
      add: jest.fn(),
      addBulk: jest.fn(),
      getJobs: jest.fn(),
      close: jest.fn().mockResolvedValue(undefined)
    })
    queues.push(instance)
    return instance
  })
}))

/** A service over a stub connection, with a queue already created for `email`. */
function makeService(): { service: QueueService; queue: (typeof queues)[number] } {
  const connection = {
    getClient: jest.fn().mockReturnValue({ id: 'client' }),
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
    enqueueTimeoutMs: 10000
  }
  const service = new QueueService(connection, options)
  service.getOrCreateQueue('email')
  const queue = queues.at(-1)
  if (queue === undefined) throw new Error('no queue was created')
  return { service, queue }
}

/** The `{ error: { code, message, details } }` envelope of a QueueException, and its status. */
function envelope(err: unknown): { code: string; details: unknown; status: number } {
  const exception = err as QueueException
  const { error } = exception.getResponse() as { error: { code: string; details: unknown } }
  return { code: error.code, details: error.details, status: exception.getStatus() }
}

beforeEach(() => {
  queues.length = 0
})

afterEach(() => {
  jest.useRealTimers()
})

describe('QueueService — what a timed-out call reports', () => {
  it.each([
    ['enqueue', (service: QueueService): Promise<Job> => service.enqueue('email', 'send', {})],
    [
      'enqueueBulk',
      (service: QueueService): Promise<Job[]> =>
        service.enqueueBulk('email', [{ name: 'send', data: {} }])
    ]
  ])('names the operation and the deadline for %s', async (operation, call) => {
    jest.useFakeTimers()
    const { service, queue } = makeService()
    queue.add.mockReturnValue(new Promise(() => undefined))
    queue.addBulk.mockReturnValue(new Promise(() => undefined))

    const outcome = call(service).catch((err: unknown) => err)
    await jest.advanceTimersByTimeAsync(10_000)

    expect(envelope(await outcome)).toStrictEqual({
      code: QUEUE_ERROR_CODES.CONNECTION_TIMEOUT,
      details: { operation, timeoutMs: 10_000 },
      status: 503
    })
  })
})

describe('QueueService — enqueueBulk failures', () => {
  // Only the deadline error passes through unchanged; any other failure, a QueueException included,
  // is reported as a failed bulk enqueue.
  it('wraps a QueueException that is not the deadline error', async () => {
    const { service, queue } = makeService()
    queue.addBulk.mockRejectedValue(new QueueException(QUEUE_ERROR_CODES.INVALID_JOB_DATA))

    const err = await service
      .enqueueBulk('email', [{ name: 'send', data: {} }])
      .catch((e: unknown) => e)

    expect(envelope(err).code).toBe(QUEUE_ERROR_CODES.BULK_ENQUEUE_FAILED)
  })

  // The status follows the cause: a batch the caller made too large is theirs to fix, a failure
  // of unknown cause inside the call is not.
  it('answers 400 for a batch over the cap and 500 for a wrapped failure', async () => {
    const { service, queue } = makeService()
    queue.addBulk.mockRejectedValue(new Error('boom'))

    const oversized = await service
      .enqueueBulk(
        'email',
        Array.from({ length: 1001 }, () => ({ name: 'send', data: {} }))
      )
      .catch((e: unknown) => e)
    const wrapped = await service
      .enqueueBulk('email', [{ name: 'send', data: {} }])
      .catch((e: unknown) => e)

    expect(envelope(oversized)).toMatchObject({
      code: QUEUE_ERROR_CODES.BULK_ENQUEUE_FAILED,
      status: 400
    })
    expect(queue.addBulk).toHaveBeenCalledTimes(1)
    expect(envelope(wrapped)).toMatchObject({
      code: QUEUE_ERROR_CODES.BULK_ENQUEUE_FAILED,
      status: 500
    })
  })
})

describe('QueueService — the getJobs window', () => {
  it('accepts a window of a single job', async () => {
    const { service, queue } = makeService()
    queue.getJobs.mockResolvedValue([{ id: '1' } as Job])

    await expect(service.getJobs('email', 'waiting', 5, 5)).resolves.toHaveLength(1)

    expect(queue.getJobs).toHaveBeenCalledWith(['waiting'], 5, 5)
  })

  it('says what a valid window is when it refuses one', async () => {
    const { service } = makeService()

    const err = await service.getJobs('email', 'waiting', 0, -1).catch((e: unknown) => e)

    expect(envelope(err)).toStrictEqual({
      code: QUEUE_ERROR_CODES.INVALID_OPTIONS,
      details: {
        reason: 'getJobs needs integers with 0 <= start <= end and at most 1000 jobs per call'
      },
      status: 400
    })
  })
})

describe('QueueService — the cause of a failed enqueueBulk', () => {
  it.each([
    ['an Error', new Error('connect ECONNREFUSED db.internal:6379')],
    ['null', null],
    ['undefined', undefined],
    ['a plain { message }', { message: 'plain failure' }],
    ['a null-prototype object', Object.create(null) as object]
  ])(
    'reports a rejection with %s as a typed exception whose cause is the rejection, not its text',
    async (_label, rejection) => {
      // Reading `.message` off a rejected value throws a TypeError for null and undefined, which
      // would replace the typed failure with a second error. The text of the failure can name the
      // host or the server, so it stays out of the response: the rejection itself is the cause.
      const { service, queue } = makeService()
      queue.addBulk.mockRejectedValue(rejection)

      const err = await service
        .enqueueBulk('email', [{ name: 'send', data: {} }])
        .catch((e: unknown) => e)

      expect((err as QueueException).getResponse()).toStrictEqual({
        error: {
          code: QUEUE_ERROR_CODES.BULK_ENQUEUE_FAILED,
          message: 'Bulk enqueue failed',
          details: { operation: 'enqueueBulk' }
        }
      })
      expect(JSON.stringify((err as QueueException).getResponse())).not.toContain('db.internal')
      expect((err as QueueException).cause).toBe(rejection)
    }
  )
})
