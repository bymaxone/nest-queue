/**
 * @fileoverview The pending line of a worker's deferred-job report ends with the worker, whichever
 * way the worker is closed: one at a time through `unregister`, or all of them at shutdown.
 * @layer server/services
 */

import { EventEmitter } from 'node:events'
import type { Redis } from 'ioredis'
import type * as LogEvent from '../utils/log-event'
import { WorkerRegistry } from './worker-registry.service'
import { QueueLifecycle } from '../lifecycle/queue-lifecycle.service'
import type { ConnectionResolver } from './connection-resolver.service'
import type { QueueEventsRegistry } from './queue-events-registry.service'
import type { QueueService } from './queue.service'
import type { FlowService } from './flow.service'
import type { ResolvedQueueOptions } from '../config/resolved-options'

/** The `stop` of every report the registry built, in the order it built them. */
const stops: jest.Mock[] = []

jest.mock('../utils/log-event', () => {
  const actual = jest.requireActual<typeof LogEvent>('../utils/log-event')
  return {
    ...actual,
    deferredJobReport: (
      ...args: Parameters<typeof actual.deferredJobReport>
    ): LogEvent.DeferredReport => {
      const report = actual.deferredJobReport(...args)
      const stop = jest.fn(report.stop)
      stops.push(stop)
      return { deferred: report.deferred, stop }
    }
  }
})

// A real emitter whose `close()` emits `closed` and then resolves. The cases below measure that the
// report stops once that event fires; a close that never settles is not simulated here.
jest.mock('bullmq', () => ({
  ...jest.requireActual<object>('bullmq'),
  Worker: jest.fn().mockImplementation(() => {
    const worker: EventEmitter & { close: jest.Mock; pause: jest.Mock } = Object.assign(
      new EventEmitter(),
      {
        pause: jest.fn().mockResolvedValue(undefined),
        close: jest.fn().mockImplementation(() => {
          worker.emit('closed')
          return Promise.resolve()
        })
      }
    )
    return worker
  })
}))

/** A fake Redis whose duplicate is a connection the registry can quit. */
function fakeRedis(): Redis {
  return {
    duplicate: jest.fn().mockImplementation(() => ({
      status: 'ready',
      on: jest.fn(),
      disconnect: jest.fn(),
      quit: jest.fn().mockResolvedValue('OK')
    }))
  } as unknown as Redis
}

const resolved = {
  connection: { url: 'redis://localhost:6379' },
  defaultJobOptions: {},
  prefix: 'bull',
  queueOptions: {},
  flows: { enabled: false },
  metrics: { enabled: false, cacheTtlMs: 5000, collectTimeoutMs: 1000 },
  shutdown: { drainTimeoutMs: 5000, drainOnShutdown: false },
  connectionReadyTimeoutMs: 10000,
  commandTimeoutMs: 5000,
  enqueueTimeoutMs: 10000
} as ResolvedQueueOptions

/** A registry with one registered worker. */
function registryWithWorker(): WorkerRegistry {
  const connection = { getClient: () => fakeRedis() } as unknown as ConnectionResolver
  const registry = new WorkerRegistry(connection, resolved)
  registry.register({ queueName: 'q', handler: () => Promise.resolve() })
  return registry
}

describe('the report of deferred jobs ends with its worker', () => {
  beforeEach(() => {
    stops.length = 0
  })

  it('stays pending while the worker is open', () => {
    registryWithWorker()

    expect(stops).toHaveLength(1)
    expect(stops[0]).not.toHaveBeenCalled()
  })

  it('stops when the worker is unregistered', async () => {
    const registry = registryWithWorker()

    await registry.unregister('q')

    expect(stops[0]).toHaveBeenCalledTimes(1)
  })

  it('stops when the shutdown closes every worker', async () => {
    const registry = registryWithWorker()
    const lifecycle = new QueueLifecycle(
      registry,
      {
        getAll: () => new Map(),
        getConnections: () => new Map()
      } as unknown as QueueEventsRegistry,
      { getCachedQueues: () => new Map(), closeAll: jest.fn() } as unknown as QueueService,
      { close: jest.fn() } as unknown as FlowService,
      { teardown: jest.fn() } as unknown as ConnectionResolver,
      resolved
    )

    await lifecycle.onModuleDestroy()

    expect(stops[0]).toHaveBeenCalledTimes(1)
  })
})
