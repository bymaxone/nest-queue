/**
 * @fileoverview Unit tests for the public `QueueService` methods that inspect a queue or act on its
 * jobs, called the way plain JavaScript can call them: with a queue name, a job id, a list of ids or
 * a bulk request of the wrong type or the wrong shape. Each such call is refused with
 * `INVALID_OPTIONS` before a queue is opened, so nothing is read and nothing is written. `Queue` is
 * mocked and counted.
 * @layer server/services
 */

import { EventEmitter } from 'node:events'
import { QueueService } from './queue.service'
import type { QueueException } from '../errors/queue-exception'
import type { ConnectionResolver } from './connection-resolver.service'
import type { ResolvedQueueOptions } from '../config/resolved-options'
import { MAX_BULK_FAILED_LIMIT, MAX_JOBS_PAGE_SIZE } from '../constants/default-options'
import { MAX_BULK_SIZE_CEILING } from '../../admin/constants/admin-defaults'

const opened: string[] = []
const mockClean = jest.fn()
const mockZscore = jest.fn()

jest.mock('bullmq', () => ({
  QueueKeys: jest.requireActual<{ QueueKeys: unknown }>('bullmq').QueueKeys,
  defaultRepeatStrategy: jest.requireActual<{ defaultRepeatStrategy: unknown }>('bullmq')
    .defaultRepeatStrategy,
  Queue: jest.fn().mockImplementation((name: unknown) => {
    opened.push(String(name))
    return Object.assign(new EventEmitter(), {
      getJobs: jest.fn().mockResolvedValue([]),
      getFailedCount: jest.fn().mockResolvedValue(0),
      clean: mockClean.mockResolvedValue([]),
      isPaused: jest.fn().mockResolvedValue(false),
      getJobCounts: jest.fn().mockResolvedValue({}),
      getJob: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(undefined),
      toKey: (key: string) => key,
      getBackend: () => ({ client: Promise.resolve({ zscore: mockZscore }) }),
      close: jest.fn().mockResolvedValue(undefined)
    })
  })
}))

/** A service over a stub connection. */
function makeService(onReady?: () => void): QueueService {
  const connection = {
    getClient: jest.fn().mockReturnValue({ id: 'client', options: {} }),
    awaitReady: jest.fn().mockImplementation(() => {
      onReady?.()
      return Promise.resolve()
    })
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
    enqueueTimeoutMs: 2000
  }
  return new QueueService(connection, options)
}

/** What a caller who ignores the types can pass where a string is expected. */
const NOT_A_STRING: readonly [string, unknown][] = [
  ['undefined', undefined],
  ['a number', 42],
  ['null', null],
  ['an object', {}],
  ['a lone surrogate', '\ud800']
]

const BAD_NAMES = NOT_A_STRING
const BAD_IDS = NOT_A_STRING

/** A request that is well-formed, to change one field of. */
const GOOD = { limit: 5, isDryRun: true }

type Call = (service: QueueService, value: unknown) => Promise<unknown>

const NAME_CALLS: readonly [string, Call][] = [
  [
    'getOrCreateQueue',
    (s, v): Promise<unknown> => Promise.resolve().then(() => s.getOrCreateQueue(v as string))
  ],
  ['isPaused', (s, v): Promise<unknown> => s.isPaused(v as string)],
  ['getJobCounts', (s, v): Promise<unknown> => s.getJobCounts(v as string)],
  ['pauseQueue', (s, v): Promise<unknown> => s.pauseQueue(v as string)],
  ['resumeQueue', (s, v): Promise<unknown> => s.resumeQueue(v as string)],
  ['getDelayedRunAt', (s, v): Promise<unknown> => s.getDelayedRunAt(v as string, ['1'])],
  ['retryJob', (s, v): Promise<unknown> => s.retryJob(v as string, '1')],
  ['removeJob', (s, v): Promise<unknown> => s.removeJob(v as string, '1')],
  ['bulkFailed', (s, v): Promise<unknown> => s.bulkFailed(v as string, 'requeue', GOOD)]
]

const REFUSED = 'queue.invalid_options'

/** The code a rejection carries in its response envelope. */
async function refusalOf(run: Promise<unknown>): Promise<string> {
  try {
    await run
  } catch (err) {
    return ((err as QueueException).getResponse() as { error: { code: string } }).error.code
  }
  return 'resolved'
}

/** The reason a refusal carries, which names the field and never the value. */
async function reasonOf(run: Promise<unknown>): Promise<unknown> {
  try {
    await run
  } catch (err) {
    return ((err as QueueException).getResponse() as { error: { details: { reason: string } } })
      .error.details.reason
  }
  return 'resolved'
}

beforeEach(() => {
  opened.length = 0
  mockClean.mockClear()
  mockZscore.mockReset().mockResolvedValue(null)
})

describe.each(NAME_CALLS)('%s given a queue name that is not a string', (_name, call) => {
  it.each(BAD_NAMES)('refuses %s before a queue is opened', async (_label, value) => {
    expect(await refusalOf(call(makeService(), value))).toBe(REFUSED)
    expect(opened).toHaveLength(0)
  })

  it.each(BAD_NAMES.filter(([label]) => label !== 'a lone surrogate'))(
    'says the queue name must be a string for %s, without echoing it',
    async (_label, value) => {
      expect(await reasonOf(call(makeService(), value))).toBe('queueName must be a string')
    }
  )
})

describe.each([
  ['retryJob', (s: QueueService, v: unknown): Promise<unknown> => s.retryJob('q', v as string)],
  ['removeJob', (s: QueueService, v: unknown): Promise<unknown> => s.removeJob('q', v as string)]
] as const)('%s given a job id that is not a string', (_name, call) => {
  it.each(BAD_IDS)('refuses %s before a queue is opened', async (_label, value) => {
    expect(await refusalOf(call(makeService(), value))).toBe(REFUSED)
    expect(opened).toHaveLength(0)
  })

  it.each(BAD_IDS.filter(([label]) => label !== 'a lone surrogate'))(
    'says the job id must be a string for %s, without echoing it',
    async (_label, value) => {
      expect(await reasonOf(call(makeService(), value))).toBe('jobId must be a string')
    }
  )
})

describe('getDelayedRunAt given a list of ids that is not one', () => {
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'abc'],
    ['a number', 42],
    ['a list holding a number', [42]],
    ['a list holding an object', [{}]],
    ['a list holding a lone surrogate', ['\ud800']],
    ['a list longer than one page', Array.from({ length: MAX_JOBS_PAGE_SIZE + 1 }, String)]
  ])('refuses %s before a queue is opened', async (_label, value) => {
    expect(await refusalOf(makeService().getDelayedRunAt('q', value as string[]))).toBe(REFUSED)
    expect(opened).toHaveLength(0)
  })

  it.each([
    ['undefined', undefined, 'jobIds must be an array of at most 1000 ids'],
    ['a string', 'abc', 'jobIds must be an array of at most 1000 ids'],
    ['a list holding a number', [1, 42], 'jobIds[0] must be a string'],
    ['a second id that is an object', ['1', {}], 'jobIds[1] must be a string']
  ])('names what is wrong for %s, without echoing it', async (_label, value, reason) => {
    expect(await reasonOf(makeService().getDelayedRunAt('q', value as string[]))).toBe(reason)
  })

  it('accepts a full page of ids', async () => {
    const ids = Array.from({ length: MAX_JOBS_PAGE_SIZE }, String)

    expect(await refusalOf(makeService().getDelayedRunAt('q', ids))).toBe('resolved')
  })
})

describe('bulkFailed given a request a plain JavaScript caller got wrong', () => {
  const refused: readonly [string, unknown, unknown][] = [
    ['an unknown kind', 'foo', GOOD],
    ['no kind', undefined, GOOD],
    ['no request', 'discard', undefined],
    ['a null request', 'discard', null],
    ['a number for a request', 'discard', 42],
    ['a limit of -1', 'requeue', { ...GOOD, limit: -1 }],
    ['a limit of 0', 'requeue', { ...GOOD, limit: 0 }],
    ['a limit that is NaN', 'requeue', { ...GOOD, limit: NaN }],
    ['a fractional limit', 'requeue', { ...GOOD, limit: 1.5 }],
    ['an infinite limit', 'discard', { ...GOOD, limit: Infinity }],
    ['a limit above the ceiling', 'discard', { ...GOOD, limit: MAX_BULK_FAILED_LIMIT + 1 }],
    ['a limit given as text', 'discard', { ...GOOD, limit: '5' }],
    ['no limit', 'discard', { isDryRun: true }],
    ['a before that is NaN', 'discard', { ...GOOD, before: NaN }],
    ['an infinite before', 'discard', { ...GOOD, before: Infinity }],
    ['a before given as text', 'discard', { ...GOOD, before: '7' }],
    ['no isDryRun', 'discard', { limit: 5 }],
    ['an isDryRun given as text', 'discard', { ...GOOD, isDryRun: 'no' }],
    ['an isDryRun given as a number', 'discard', { ...GOOD, isDryRun: 1 }]
  ]

  it.each(refused)('refuses %s before a queue is opened', async (_label, kind, request) => {
    const run = makeService().bulkFailed('q', kind as 'discard', request as typeof GOOD)

    expect(await refusalOf(run)).toBe(REFUSED)
    expect(opened).toHaveLength(0)
  })

  it.each([
    ['an unknown kind', 'foo', GOOD, 'kind must be requeue or discard'],
    [
      'a limit of -1',
      'requeue',
      { ...GOOD, limit: -1 },
      'limit must be a whole number from 1 to 10000'
    ],
    [
      'a limit given as text',
      'requeue',
      { ...GOOD, limit: '5' },
      'limit must be a whole number from 1 to 10000'
    ],
    [
      'a before given as text',
      'requeue',
      { ...GOOD, before: '7' },
      'before must be a finite number of milliseconds'
    ],
    [
      'an infinite before',
      'requeue',
      { ...GOOD, before: Infinity },
      'before must be a finite number of milliseconds'
    ],
    ['no isDryRun', 'requeue', { limit: 5 }, 'isDryRun must be a boolean']
  ])('names what is wrong for %s, without echoing it', async (_label, kind, request, reason) => {
    const run = makeService().bulkFailed('q', kind as 'discard', request as typeof GOOD)

    expect(await reasonOf(run)).toBe(reason)
  })

  it.each([
    ['the lowest limit', { limit: 1, isDryRun: true }],
    ['the ceiling', { limit: MAX_BULK_FAILED_LIMIT, isDryRun: true }],
    ['a cutoff in the past', { ...GOOD, before: 1_000 }],
    ['a write', { limit: 5, isDryRun: false }]
  ])('accepts %s', async (_label, request) => {
    expect(await refusalOf(makeService().bulkFailed('q', 'requeue', request))).toBe('resolved')
    expect(opened).toHaveLength(1)
  })
})

describe('the ceiling of one bulk call', () => {
  it('is the highest maxBulkSize the admin accepts, so the admin never asks for more than the service takes', () => {
    expect(MAX_BULK_FAILED_LIMIT).toBe(MAX_BULK_SIZE_CEILING)
  })
})

describe('a request changed after it was checked', () => {
  it('writes only what the checked request asked for: a dry run stays a dry run', async () => {
    let reads = 0
    const request = {
      limit: 5,
      get isDryRun(): boolean {
        reads += 1
        return reads === 1
      }
    }

    await makeService().bulkFailed('q', 'discard', request)

    expect(mockClean).not.toHaveBeenCalled()
  })

  it('reads each field of the request once', async () => {
    const reads: string[] = []
    const request = new Proxy(
      { limit: 5, before: 1_000, isDryRun: true },
      {
        get(target, key): unknown {
          reads.push(String(key))
          return Reflect.get(target, key) as unknown
        }
      }
    )

    await makeService().bulkFailed('q', 'discard', request)

    expect(reads.sort()).toEqual(['before', 'isDryRun', 'limit'])
  })

  it('looks up only the ids that were checked, not ones put in the list while it waited', async () => {
    const ids = ['1', '2']
    const service = makeService(() => {
      ids[0] = '99'
      ids.push('100')
    })

    await service.getDelayedRunAt('q', ids)

    expect(mockZscore.mock.calls.map((call: unknown[]) => call[1])).toEqual(['1', '2'])
  })

  it('refuses a list with a hole, which the list check would otherwise skip over', async () => {
    const ids = new Array<string>(2)
    ids[1] = '2'

    expect(await refusalOf(makeService().getDelayedRunAt('q', ids))).toBe(REFUSED)
    expect(opened).toHaveLength(0)
  })
})

describe('the cutoff of a discard', () => {
  it.each([
    ['is applied when the request has one', { before: 1_000 }, true],
    ['is not applied when the request has none', {}, false]
  ])('%s', async (_label, cutoff, isApplied) => {
    await makeService().bulkFailed('q', 'discard', { limit: 5, isDryRun: false, ...cutoff })

    const grace = (mockClean.mock.calls[0] as unknown[])[0] as number
    expect(grace > 0).toBe(isApplied)
  })
})
