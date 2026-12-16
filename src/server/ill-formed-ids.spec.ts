/**
 * @fileoverview Every entry point that turns a caller string into part of a Redis key refuses a
 * lone surrogate before BullMQ is asked anything, and still accepts a well-formed U+FFFD. BullMQ
 * encodes a key as UTF-8, which writes a lone surrogate as U+FFFD, so without the refusal two ids
 * that differ only in a lone surrogate name one key. The BullMQ classes are mocked: what is pinned
 * is that nothing reaches them.
 * @layer server
 */

import { EventEmitter } from 'node:events'
import type * as BullMq from 'bullmq'
import type { FlowJob } from 'bullmq'
import { QueueKeys } from 'bullmq'
import type { Redis } from 'ioredis'
import { QueueService } from './services/queue.service'
import { WorkerRegistry } from './services/worker-registry.service'
import { ProcessorDiscoveryService } from './services/processor-discovery.service'
import { QueueObserverRegistry } from './observability/queue-observer'
import { hasLoneSurrogate } from './utils/assert-well-formed'
import { QueueEventsRegistry } from './services/queue-events-registry.service'
import { validateOptions } from './config/validate-options'
import { snapshotJobOptions, snapshotOptions } from './config/snapshot-options'
import { assertJobInputs, assertFlowTree } from './utils/assert-job-inputs'
import { KEY_MATERIAL_OPTION_PATHS } from './utils/key-material-options'
import { QueueException } from './errors/queue-exception'
import { QUEUE_ERROR_CODES } from './constants/error-codes'
import type { ConnectionResolver } from './services/connection-resolver.service'
import type { ResolvedQueueOptions } from './config/resolved-options'

/** Every BullMQ object any entry point could have built. */
const built: string[] = []

jest.mock('bullmq', () => {
  const actual = jest.requireActual<typeof BullMq>('bullmq')
  /** A fake that records its construction and behaves as an emitter, like BullMQ's own classes. */
  const fake = (label: string): jest.Mock =>
    jest.fn().mockImplementation(() =>
      Object.assign(new EventEmitter(), {
        add: jest.fn().mockResolvedValue({ id: 'x' }),
        addBulk: jest.fn().mockResolvedValue([]),
        getJob: jest.fn().mockResolvedValue(undefined),
        upsertJobScheduler: jest.fn().mockResolvedValue(undefined),
        removeJobScheduler: jest.fn().mockResolvedValue(true),
        close: jest.fn().mockResolvedValue(undefined),
        constructed: built.push(label)
      })
    )
  return {
    QueueKeys: actual.QueueKeys,
    defaultRepeatStrategy: actual.defaultRepeatStrategy,
    Queue: fake('Queue'),
    Worker: fake('Worker'),
    QueueEvents: fake('QueueEvents')
  }
})

const HIGH = '\uD800'
const LOW = '\uDC00'
/** The sentinel inputs: a lone high, a lone low, and a high surrogate that is not paired with a low. */
const ILL_FORMED = [`a${HIGH}`, `a${LOW}`, `${LOW}${HIGH}`, `${HIGH}b`] as const
/** A pair is well-formed, and so is a real U+FFFD. */
const WELL_FORMED = ['a😀', 'a�', 'plain'] as const

function options(): ResolvedQueueOptions {
  return {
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
}

function connection(): ConnectionResolver {
  const redis = {
    duplicate: jest.fn().mockImplementation(() =>
      Object.assign(new EventEmitter(), {
        status: 'ready',
        disconnect: jest.fn(),
        quit: jest.fn().mockResolvedValue('OK')
      })
    )
  } as unknown as Redis
  return {
    getClient: jest.fn().mockReturnValue(redis),
    awaitReady: jest.fn().mockResolvedValue(undefined)
  } as unknown as ConnectionResolver
}

/** What `work` threw or rejected with, or `undefined` when it returned. */
async function refusal(work: () => unknown): Promise<QueueException | undefined> {
  try {
    await work()
  } catch (err) {
    return err as QueueException
  }
  return undefined
}

function expectRefused(error: QueueException | undefined, field: string): void {
  expect(error).toBeInstanceOf(QueueException)
  expect(error?.getStatus()).toBe(400)
  expect(JSON.stringify(error?.getResponse())).toContain(`${field} must be well-formed UTF-16`)
  // The refusal names the field and never the value the caller sent.
  expect(JSON.stringify(error?.getResponse())).not.toMatch(/\\ud800|\\udc00/i)
}

beforeEach(() => {
  built.length = 0
})

describe('the collision the refusal prevents', () => {
  it('shows BullMQ keying a lone surrogate and U+FFFD identically', () => {
    const keys = new QueueKeys('bull')
    const encoded = (name: string): string => Buffer.from(keys.toKey(name, 'id')).toString('hex')
    expect(encoded(`q${HIGH}`)).toBe(encoded('q�'))
    expect(encoded(`q${HIGH}`)).toBe(encoded(`q${LOW}`))
    expect(encoded('q�')).not.toBe(encoded('qx'))
  })
})

describe.each(ILL_FORMED)('a lone surrogate (%j)', (bad) => {
  it('is refused as a queue name by every QueueService call, before a Queue exists', async () => {
    const service = new QueueService(connection(), options())
    expectRefused(await refusal(() => service.getOrCreateQueue(bad)), 'queueName')
    expectRefused(await refusal(() => service.enqueue(bad, 'job', {})), 'queueName')
    expectRefused(await refusal(() => service.enqueueBulk(bad, [])), 'queueName')
    expectRefused(await refusal(() => service.getJob(bad, 'job-1')), 'queueName')
    expectRefused(await refusal(() => service.getMetrics(bad)), 'queueName')
    expectRefused(await refusal(() => service.pauseQueue(bad)), 'queueName')
    expectRefused(await refusal(() => service.removeJobScheduler(bad, 's')), 'queueName')
    expect(built).toEqual([])
  })

  it.each([
    ['options.jobId', { jobId: bad }],
    ['options.repeatJobKey', { repeatJobKey: bad }],
    ['options.parent.id', { parent: { id: bad, queue: 'q' } }],
    ['options.parent.queue', { parent: { id: 'p', queue: bad } }],
    ['options.deduplication.id', { deduplication: { id: bad } }]
  ])(
    'is refused in %s, on enqueue, bulk enqueue and flow-free option checks',
    async (field, opts) => {
      const service = new QueueService(connection(), options())
      expectRefused(await refusal(() => service.enqueue('q', 'job', {}, opts)), field)
      expectRefused(
        await refusal(() => service.enqueueBulk('q', [{ name: 'job', data: {}, options: opts }])),
        field
      )
      expectRefused(await refusal(() => assertJobInputs(opts, 'options')), field)
      expect(built).toEqual([])
    }
  )

  it('is refused as a job id on a read and as a scheduler id', async () => {
    const service = new QueueService(connection(), options())
    expectRefused(await refusal(() => service.getJob('q', bad)), 'jobId')
    expectRefused(await refusal(() => service.removeJobScheduler('q', bad)), 'schedulerId')
    expectRefused(
      await refusal(() => service.upsertJobScheduler('q', bad, { every: 1000 })),
      'schedulerId'
    )
    expect(built).toEqual([])
  })

  it.each(['key', 'jobId'])('is refused in repeat.%s of a schedule', async (name) => {
    const service = new QueueService(connection(), options())
    const repeat = { every: 1000, [name]: bad }
    expectRefused(
      await refusal(() => service.upsertJobScheduler('q', 's', repeat)),
      `repeat.${name}`
    )
    expect(built).toEqual([])
  })

  it('is refused in the queue name and prefix of every node of a flow, children included', async () => {
    const child = (extra: object): FlowJob => ({ name: 'c', queueName: 'q', ...extra })
    for (const [field, node] of [
      ['flow.queueName', { name: 'p', queueName: bad }],
      ['flow.prefix', { name: 'p', queueName: 'q', prefix: bad }],
      [
        'flow.children[0].queueName',
        { name: 'p', queueName: 'q', children: [child({ queueName: bad })] }
      ],
      [
        'flow.children[0].children[0].prefix',
        { name: 'p', queueName: 'q', children: [child({ children: [child({ prefix: bad })] })] }
      ]
    ] as [string, FlowJob][]) {
      expectRefused(await refusal(() => assertFlowTree(node, 'flow')), field)
    }
  })

  it('is refused in the opts.repeatJobKey of a flow child two levels down', async () => {
    const node: FlowJob = {
      name: 'p',
      queueName: 'q',
      children: [
        {
          name: 'c',
          queueName: 'q',
          children: [{ name: 'g', queueName: 'q', opts: { repeatJobKey: bad } }]
        }
      ]
    }
    expectRefused(await refusal(() => assertFlowTree(node, 'flow')), 'options.repeatJobKey')
  })

  it('is refused as a job name, which BullMQ stores as U+FFFD and routes a handler by', async () => {
    const service = new QueueService(connection(), options())
    expectRefused(await refusal(() => service.enqueue('q', bad, {})), 'jobName')
    expectRefused(
      await refusal(() =>
        service.enqueueBulk('q', [
          { name: 'ok', data: {} },
          { name: bad, data: {} }
        ])
      ),
      'jobs[1].name'
    )
    expectRefused(
      await refusal(() => service.upsertJobScheduler('q', 's', { every: 1000 }, { name: bad })),
      'template.name'
    )
    for (const [field, node] of [
      ['flow.name', { name: bad, queueName: 'q' }],
      [
        'flow.children[0].name',
        { name: 'p', queueName: 'q', children: [{ name: bad, queueName: 'q' }] }
      ],
      [
        'flow.children[0].children[0].name',
        {
          name: 'p',
          queueName: 'q',
          children: [{ name: 'c', queueName: 'q', children: [{ name: bad, queueName: 'q' }] }]
        }
      ]
    ] as [string, FlowJob][]) {
      expectRefused(await refusal(() => assertFlowTree(node, 'flow')), field)
    }
    expect(built).toEqual([])
  })

  it('is refused as the name of a @Process handler, so a handler cannot answer to two names', async () => {
    const discovery = new ProcessorDiscoveryService({} as never, {} as never, {} as never)
    expectRefused(
      await refusal(() =>
        discovery.buildDispatcher({ run: () => 1 }, [{ jobName: bad, methodKey: 'run' }])
      ),
      '@Process jobName'
    )
  })

  it.each([
    ['template.opts.jobId', { jobId: bad }],
    ['template.opts.repeatJobKey', { repeatJobKey: bad }],
    ['template.opts.parent.id', { parent: { id: bad, queue: 'q' } }],
    ['template.opts.parent.queue', { parent: { id: 'p', queue: bad } }],
    ['template.opts.deduplication.id', { deduplication: { id: bad } }]
  ])(
    'is refused in the scheduler %s, which BullMQ merges into every job it makes',
    async (field, opts) => {
      const service = new QueueService(connection(), options())
      expectRefused(
        await refusal(() => service.upsertJobScheduler('q', 's', { every: 1000 }, { opts })),
        field.replace('template.opts', 'options')
      )
      expect(built).toEqual([])
    }
  )

  it('is refused as a queue name before an observer of the enqueue sees it', async () => {
    const observers = new QueueObserverRegistry()
    const traced: unknown[] = []
    observers.register({
      traceEnqueue: (info, _carrier, run) => {
        traced.push(info)
        return run()
      }
    })
    const service = new QueueService(connection(), options(), observers)
    expectRefused(await refusal(() => service.enqueue(bad, 'job', {})), 'queueName')
    expectRefused(await refusal(() => service.enqueueBulk(bad, [])), 'queueName')
    expect(traced).toEqual([])
    expect(built).toEqual([])
  })

  it('refuses a scheduler template option BullMQ would drop, as it does for a job', async () => {
    const service = new QueueService(connection(), options())
    const error = await refusal(() =>
      service.upsertJobScheduler('q', 's', { every: 1000 }, { opts: { delay: Infinity } })
    )
    expect(error).toBeInstanceOf(QueueException)
    expect(error?.getResponse()).toMatchObject({
      error: { code: QUEUE_ERROR_CODES.INVALID_OPTIONS }
    })
    expect(JSON.stringify(error?.getResponse())).toContain('template.opts.delay')
    expect(built).toEqual([])
  })

  it('is refused as a worker queue name and as a queue events name', async () => {
    const workers = new WorkerRegistry(connection(), options())
    expectRefused(
      await refusal(() => workers.register({ queueName: bad, handler: () => Promise.resolve() })),
      'queueName'
    )
    expectRefused(
      await refusal(() => workers.registerSandboxed({ queueName: bad, processorFile: '/p.js' })),
      'queueName'
    )
    const events = new QueueEventsRegistry(connection(), options())
    expectRefused(await refusal(() => events.getOrCreate(bad)), 'queueName')
    expect(built).toEqual([])
  })

  it.each([
    ['defaultJobOptions.jobId', { jobId: bad }],
    ['defaultJobOptions.repeatJobKey', { repeatJobKey: bad }],
    ['defaultJobOptions.parent.id', { parent: { id: bad, queue: 'q' } }],
    ['defaultJobOptions.parent.queue', { parent: { id: 'p', queue: bad } }],
    ['defaultJobOptions.deduplication.id', { deduplication: { id: bad } }]
  ])('is refused in the module %s', async (field, defaults) => {
    const error = await refusal(() => {
      validateOptions({
        connection: { url: 'redis://localhost:6379' },
        defaultJobOptions: defaults
      })
    })
    expectRefused(error, field)
  })

  it('is refused as the module prefix', async () => {
    const error = await refusal(() => {
      validateOptions({ connection: { url: 'redis://localhost:6379' }, prefix: bad })
    })
    expectRefused(error, 'prefix')
    expect(error?.getResponse()).toMatchObject({
      error: { code: QUEUE_ERROR_CODES.INVALID_OPTIONS }
    })
  })
})

/** An object whose `id` answers well-formed once and ill-formed on every later read. */
function flippingDeduplication(): { id: string } {
  let reads = 0
  return {
    get id(): string {
      reads += 1
      return reads === 1 ? 'ok' : `a${HIGH}`
    }
  }
}

describe('a deduplication id that changes between reads', () => {
  it('is read once, so the id that was checked is the id that is forwarded', () => {
    const checked = assertJobInputs({ deduplication: flippingDeduplication() }, 'options')
    expect(checked?.deduplication?.id).toBe('ok')
    expect(checked?.deduplication?.id).toBe('ok')
  })

  it('is read once for the module defaults, so the id that was checked is the id that is kept', () => {
    const kept = snapshotOptions({
      connection: { url: 'redis://localhost:6379' },
      defaultJobOptions: { deduplication: flippingDeduplication() }
    }).defaultJobOptions
    expect(kept?.deduplication?.id).toBe('ok')
    expect(kept?.deduplication?.id).toBe('ok')
  })
})

/** The nested job-option objects the checks read, each with one field that answers differently on a later read. */
const NESTED_OPTIONS = [
  ['parent', 'id', { queue: 'q' }, 'p', `a${HIGH}`],
  ['parent', 'queue', { id: 'p' }, 'q', `a${HIGH}`],
  ['deduplication', 'id', {}, 'ok', `a${HIGH}`],
  ['backoff', 'delay', { type: 'fixed' }, 500, -1],
  ['removeOnComplete', 'count', {}, 10, -1],
  ['removeOnFail', 'age', {}, 60, -1]
] as const

/** An object holding `rest` and a `field` that answers `good` once and `bad` on every later read. */
function flippingObject(
  field: string,
  rest: object,
  good: unknown,
  bad: unknown
): Record<string, unknown> {
  let reads = 0
  return Object.defineProperty({ ...rest }, field, {
    enumerable: true,
    get: () => {
      reads += 1
      return reads === 1 ? good : bad
    }
  })
}

type NestedRead = (nested: object, name: string) => unknown

/** Each place the library reads job options once: a single job, a flow root, a flow child, the module defaults and a scheduler template. */
const NESTED_READS: readonly (readonly [string, NestedRead])[] = [
  ['a job', (nested, name): unknown => assertJobInputs({ [name]: nested }, 'options')],
  [
    'a flow root',
    (nested, name): unknown =>
      assertFlowTree({ name: 'f', queueName: 'q', opts: { [name]: nested } }, 'flow').opts
  ],
  [
    'a flow child',
    (nested, name): unknown =>
      assertFlowTree(
        {
          name: 'f',
          queueName: 'q',
          children: [{ name: 'c', queueName: 'q', opts: { [name]: nested } }]
        },
        'flow'
      ).children?.[0]?.opts
  ],
  [
    'the module defaults',
    (nested, name): unknown =>
      snapshotOptions({
        connection: { url: 'redis://localhost:6379' },
        defaultJobOptions: { [name]: nested }
      }).defaultJobOptions
  ],
  ['a scheduler template', (nested, name): unknown => snapshotJobOptions({ [name]: nested })]
]

describe.each(NESTED_OPTIONS)(
  '%s.%s that answers differently on a later read',
  (name, field, rest, good, bad) => {
    it.each(NESTED_READS)(
      'is read once in %s, so what was checked is what is kept',
      (_place, read) => {
        const kept = read(flippingObject(field, rest, good, bad), name) as Record<
          string,
          Record<string, unknown>
        >
        expect(kept[name]?.[field]).toBe(good)
        expect(kept[name]?.[field]).toBe(good)
      }
    )
  }
)

describe.each(WELL_FORMED)('a well-formed string (%j)', (good) => {
  it('is accepted wherever a lone surrogate is refused', async () => {
    const service = new QueueService(connection(), options())
    await service.enqueue(good, 'job', {}, { jobId: good, deduplication: { id: good } })
    await service.getJob(good, good)
    await service.upsertJobScheduler(good, good, { every: 1000 })
    await service.removeJobScheduler(good, good)
    expect(() => assertFlowTree({ name: 'p', queueName: good, prefix: good }, 'flow')).not.toThrow()
    expect(() => new QueueEventsRegistry(connection(), options()).getOrCreate(good)).not.toThrow()
    expect(() => {
      validateOptions({
        connection: { url: 'redis://localhost:6379' },
        prefix: good,
        defaultJobOptions: { deduplication: { id: good } }
      })
    }).not.toThrow()
  })
})

/** Job options holding `value` at `path`, such as `{ parent: { id: value } }`. */
function optionsAt(path: readonly string[], value: string): Record<string, unknown> {
  const [head, ...rest] = path
  if (head === undefined) throw new Error('empty path')
  return { [head]: rest.length === 0 ? value : optionsAt(rest, value) }
}

describe.each(KEY_MATERIAL_OPTION_PATHS.map((path) => [path.join('.'), path] as const))(
  'the key-material option %s',
  (name, path) => {
    it('is refused in a job and in the module defaults alike', async () => {
      const options = optionsAt(path, `a${HIGH}`)
      expectRefused(await refusal(() => assertJobInputs(options, 'options')), `options.${name}`)
      expectRefused(
        await refusal(() => {
          validateOptions({
            connection: { url: 'redis://localhost:6379' },
            defaultJobOptions: options
          })
        }),
        `defaultJobOptions.${name}`
      )
    })
  }
)

describe('what counts as a lone surrogate', () => {
  it('is a string with an unpaired surrogate, and nothing a string conversion would turn into one', () => {
    expect(hasLoneSurrogate(HIGH)).toBe(true)
    expect(hasLoneSurrogate([HIGH])).toBe(false)
    expect(hasLoneSurrogate({ toString: () => HIGH })).toBe(false)
    expect(hasLoneSurrogate(undefined)).toBe(false)
  })
})
