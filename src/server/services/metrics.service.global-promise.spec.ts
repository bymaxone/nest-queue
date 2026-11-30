/**
 * @fileoverview Unit tests that `getAll` joins the reads of every queue without the global `Promise`
 * binding: a host that replaced it after load, with a subclass that counts what it builds, is asked
 * for nothing, and the snapshots still come back in the order of the cached queues.
 * @layer server/services
 */

import { MetricsService } from './metrics.service'
import type { QueueService } from './queue.service'
import type { QueueMetrics } from '../../shared/types/queue-metrics.types'

/** The binding as the host found it, put back after each test. */
const GLOBAL_PROMISE = globalThis.Promise

afterEach(() => {
  globalThis.Promise = GLOBAL_PROMISE
})

/** Replace the global binding with a subclass that counts every promise it is asked to build. */
function countGlobalBuilds(): { built: () => number } {
  let built = 0
  globalThis.Promise = class Counting<T> extends GLOBAL_PROMISE<T> {
    constructor(
      executor: (resolve: (value: T) => void, reject: (reason?: unknown) => void) => void
    ) {
      built += 1
      super(executor)
    }
  } as PromiseConstructor
  return { built: () => built }
}

/** A snapshot for `queue`. */
function snapshot(queue: string): QueueMetrics {
  return {
    queue,
    counts: { waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 },
    collectedAt: '2026-01-01T00:00:00.000Z'
  }
}

/** A service over cached queues whose reads resolve through the saved constructor, not the binding. */
function serviceOver(names: readonly string[]): MetricsService {
  const queueService = {
    getMetrics: (name: string): Promise<QueueMetrics> => GLOBAL_PROMISE.resolve(snapshot(name)),
    getCachedQueues: (): Map<string, object> => new Map(names.map((name) => [name, {}]))
  }
  return new MetricsService(queueService as unknown as QueueService, true, 5000)
}

describe('MetricsService.getAll under a replaced global Promise', () => {
  it('builds nothing from the binding and answers every queue in order', async () => {
    const service = serviceOver(['first', 'second'])
    const counting = countGlobalBuilds()

    const all = service.getAll()
    const builtByTheCall = counting.built()
    globalThis.Promise = GLOBAL_PROMISE

    await expect(all).resolves.toEqual([snapshot('first'), snapshot('second')])
    expect(builtByTheCall).toBe(0)
  })
})
