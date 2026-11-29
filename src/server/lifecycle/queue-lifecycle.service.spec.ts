/**
 * @fileoverview Unit tests for QueueLifecycle. Every BullMQ resource and
 * registry is mocked so the ordered shutdown protocol, the bounded drain, the
 * conditional queue drain, and the swallowed-error behavior can be exercised
 * without a real Redis.
 * @layer server/lifecycle
 */

import { loggedEvents, loggedMessages } from '../utils/log-lines'
import { Logger } from '@nestjs/common'
import type { Queue, QueueEvents, Worker } from 'bullmq'
import type { Redis } from 'ioredis'
import { QueueLifecycle } from './queue-lifecycle.service'
import { isAbandoned } from '../utils/abandoned-workers'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'
import type { ResolvedQueueOptions } from '../config/resolved-options'
import type { ConnectionResolver } from '../services/connection-resolver.service'
import type { FlowService } from '../services/flow.service'
import type { QueueService } from '../services/queue.service'
import type { WorkerRegistry } from '../services/worker-registry.service'
import type { QueueEventsRegistry } from '../services/queue-events-registry.service'

/** Records the relative order in which teardown steps fire. */
const order: string[] = []

/** Build resolved options with the shutdown knobs under test. */
function makeResolved(shutdown?: Partial<ResolvedQueueOptions['shutdown']>): ResolvedQueueOptions {
  return {
    connection: { url: 'redis://localhost:6379' },
    defaultJobOptions: {},
    prefix: 'bull',
    queueOptions: {},
    flows: { enabled: false },
    metrics: { enabled: false, cacheTtlMs: 5000, collectTimeoutMs: 1000 },
    shutdown: { drainTimeoutMs: 5000, drainOnShutdown: false, ...shutdown },
    connectionReadyTimeoutMs: 10000,
    commandTimeoutMs: 5000,
    enqueueTimeoutMs: 10000
  }
}

/**
 * A worker mock whose `close` distinguishes graceful (`close()`) from force (`close(true)`), and
 * whose `pause` (stop fetching and wait for the active jobs) settles at once unless given.
 */
function makeWorker(
  close: jest.Mock,
  pause: jest.Mock = jest.fn().mockResolvedValue(undefined)
): Worker {
  return { close, pause } as unknown as Worker
}

/** A queue-events mock with a controllable `close`. */
function makeQueueEvents(close: jest.Mock): QueueEvents {
  return { close } as unknown as QueueEvents
}

/** A queue mock with controllable `close` and `drain`. */
function makeQueue(close: jest.Mock, drain: jest.Mock): Queue {
  return { close, drain } as unknown as Queue
}

/** A duplicated-connection mock with controllable `quit` and `disconnect`. */
function makeConnection(quit: jest.Mock, disconnect: jest.Mock): Redis {
  return { quit, disconnect } as unknown as Redis
}

/** Assemble a QueueLifecycle over the supplied collaborators. */
function makeLifecycle(args: {
  workers?: ReadonlyMap<string, Worker>
  workerConnections?: ReadonlyMap<string, Redis>
  events?: ReadonlyMap<string, QueueEvents>
  eventConnections?: ReadonlyMap<string, Redis>
  queues?: ReadonlyMap<string, Queue>
  queuesCloseAll?: jest.Mock
  flowDestroy?: jest.Mock
  connectionDestroy?: jest.Mock
  resolved?: ResolvedQueueOptions
}): {
  lifecycle: QueueLifecycle
  queuesCloseAll: jest.Mock
  flowDestroy: jest.Mock
  connectionDestroy: jest.Mock
} {
  const queuesCloseAll = args.queuesCloseAll ?? jest.fn().mockResolvedValue(undefined)
  const flowDestroy = args.flowDestroy ?? jest.fn().mockResolvedValue(undefined)
  const connectionDestroy = args.connectionDestroy ?? jest.fn().mockResolvedValue(undefined)

  const workers = {
    getAll: () => args.workers ?? new Map<string, Worker>(),
    getConnections: () => args.workerConnections ?? new Map<string, Redis>()
  } as unknown as WorkerRegistry
  const events = {
    getAll: () => args.events ?? new Map<string, QueueEvents>(),
    getConnections: () => args.eventConnections ?? new Map<string, Redis>()
  } as unknown as QueueEventsRegistry
  const queues = {
    getCachedQueues: () => args.queues ?? new Map<string, Queue>(),
    closeAll: queuesCloseAll
  } as unknown as QueueService
  const flow = { close: flowDestroy } as unknown as FlowService
  const connection = { teardown: connectionDestroy } as unknown as ConnectionResolver

  const lifecycle = new QueueLifecycle(
    workers,
    events,
    queues,
    flow,
    connection,
    args.resolved ?? makeResolved()
  )
  return { lifecycle, queuesCloseAll, flowDestroy, connectionDestroy }
}

/** Run both hooks in the order NestJS does when the application closes. */
async function closeApp(lifecycle: QueueLifecycle): Promise<void> {
  await lifecycle.onModuleDestroy()
  await lifecycle.onApplicationShutdown()
}

/** A mock that notes `label` in `order` when called and resolves to `value`. */
function recordsStep(label: string, value?: string): jest.Mock {
  return jest.fn().mockImplementation(() => {
    order.push(label)
    return Promise.resolve(value)
  })
}

/** An event whose message contains `part`. */
function saying(part: string): unknown {
  return expect.objectContaining({ message: expect.stringContaining(part) as string })
}

let warnSpy: jest.SpyInstance
let logSpy: jest.SpyInstance

beforeEach(() => {
  order.length = 0
  logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
  warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
})

describe('QueueLifecycle shutdown — happy path', () => {
  it('runs the teardown steps in the documented order', async () => {
    // workers → queue-events → duplicated connections, then (after the HTTP server) flow → queues → connection.
    const workerClose = recordsStep('worker')
    const eventsClose = recordsStep('events')
    const workerQuit = recordsStep('worker-conn', 'OK')
    const eventQuit = recordsStep('event-conn', 'OK')
    const queueClose = jest.fn().mockResolvedValue(undefined)
    const queueDrain = jest.fn().mockResolvedValue(undefined)
    // Closing the queues belongs to QueueService.closeAll (covered by its own
    // spec); what this test owns is WHERE that step falls in the sequence.
    const queuesCloseAll = recordsStep('queue')
    const flowDestroy = recordsStep('flow')
    const connectionDestroy = recordsStep('connection')

    const { lifecycle } = makeLifecycle({
      workers: new Map([['email', makeWorker(workerClose)]]),
      workerConnections: new Map([['email', makeConnection(workerQuit, jest.fn())]]),
      events: new Map([['email', makeQueueEvents(eventsClose)]]),
      eventConnections: new Map([['email', makeConnection(eventQuit, jest.fn())]]),
      queues: new Map([['email', makeQueue(queueClose, queueDrain)]]),
      queuesCloseAll,
      flowDestroy,
      connectionDestroy
    })

    await closeApp(lifecycle)

    expect(order).toEqual([
      'worker',
      'events',
      'worker-conn',
      'event-conn',
      'flow',
      'queue',
      'connection'
    ])
    expect(workerClose).toHaveBeenCalledWith()
    expect(queueDrain).not.toHaveBeenCalled()
    expect(logSpy).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'QUEUE_SHUTDOWN_COMPLETE', forcedWorkers: 0 })
    )
    expect(logSpy).toHaveBeenCalledWith(saying('(0 worker(s) stopped without draining)'))
  })

  it('is a no-op-safe sweep when nothing was registered', async () => {
    // Empty registries must complete without throwing and still tear down the connection.
    const { lifecycle, connectionDestroy } = makeLifecycle({})
    await expect(closeApp(lifecycle)).resolves.toBeUndefined()
    expect(connectionDestroy).toHaveBeenCalledTimes(1)
  })

  it('reports the true elapsed time (end minus start) in the completion log', async () => {
    // The summary measures `Date.now() - start`; with a frozen clock the elapsed
    // window is exactly 0ms, which a sign/operator flip on the subtraction breaks.
    jest.useFakeTimers()
    jest.setSystemTime(1_000)
    const { lifecycle } = makeLifecycle({})

    await closeApp(lifecycle)

    expect(logSpy).toHaveBeenCalledWith({
      event: 'QUEUE_SHUTDOWN_COMPLETE',
      message: 'Queue shutdown complete in 0ms (0 worker(s) stopped without draining)',
      durationMs: 0,
      forcedWorkers: 0
    })
    jest.useRealTimers()
  })
})

describe('QueueLifecycle shutdown — bounded drain', () => {
  it('force-closes a worker that exceeds the drain budget and continues teardown', async () => {
    // A graceful close that never resolves must be force-closed after the timeout.
    jest.useFakeTimers()
    const close = jest
      .fn()
      .mockImplementation((force?: boolean) =>
        force === true
          ? Promise.reject(new Error('force failed'))
          : new Promise<void>(() => undefined)
      )
    const connectionDestroy = jest.fn().mockResolvedValue(undefined)
    const { lifecycle } = makeLifecycle({
      workers: new Map([['slow', makeWorker(close)]]),
      connectionDestroy,
      resolved: makeResolved({ drainTimeoutMs: 5000 })
    })

    const pending = closeApp(lifecycle)
    await jest.advanceTimersByTimeAsync(5000)
    await pending
    // Flush the fire-and-forget force-close rejection handler.
    await Promise.resolve()

    expect(close).toHaveBeenCalledWith()
    expect(close).toHaveBeenCalledWith(true)
    expect(warnSpy).toHaveBeenCalledWith(saying(QUEUE_ERROR_CODES.SHUTDOWN_TIMEOUT_EXCEEDED))
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'QUEUE_WORKER_DRAIN_TIMEOUT',
        queue: 'slow',
        drainTimeoutMs: 5000
      })
    )
    // The warning must name the offending worker and quote the elapsed drain budget…
    expect(warnSpy).toHaveBeenCalledWith(saying('"slow"'))
    expect(warnSpy).toHaveBeenCalledWith(saying('5000ms drain budget'))
    // …and explain the at-least-once consequence (the job stalls and is retried).
    expect(warnSpy).toHaveBeenCalledWith(saying('stalled and is retried'))
    expect(connectionDestroy).toHaveBeenCalledTimes(1)
    expect(logSpy).toHaveBeenCalledWith(saying('1 worker(s) stopped without draining'))
    jest.useRealTimers()
  })

  it('clears the drain timer after a graceful close completes', async () => {
    // The bounded-drain timer must be cleared on the happy path so no stray timer
    // survives a worker that closed within budget (no leaked handle, no late reject).
    const setSpy = jest.spyOn(global, 'setTimeout')
    const clearSpy = jest.spyOn(global, 'clearTimeout')
    const workerClose = jest.fn<Promise<void>, []>().mockResolvedValue(undefined)
    const { lifecycle } = makeLifecycle({
      workers: new Map([['email', makeWorker(workerClose)]])
    })

    await closeApp(lifecycle)

    // Exactly one drain timer is armed; it must be cleared with the same handle.
    expect(setSpy).toHaveBeenCalledTimes(1)
    const timer = setSpy.mock.results[0]?.value as ReturnType<typeof setTimeout>
    expect(clearSpy).toHaveBeenCalledWith(timer)
    setSpy.mockRestore()
    clearSpy.mockRestore()
  })

  it('treats a rejected graceful close as a forced worker without timing out', async () => {
    // A close() that rejects immediately is escalated to a force-close on the same path.
    const close = jest
      .fn()
      .mockImplementation((force?: boolean) =>
        force === true ? Promise.resolve() : Promise.reject(new Error('graceful close failed'))
      )
    const { lifecycle } = makeLifecycle({
      workers: new Map([['email', makeWorker(close)]])
    })

    await expect(closeApp(lifecycle)).resolves.toBeUndefined()
    expect(close).toHaveBeenCalledWith(true)
  })
})

describe('QueueLifecycle shutdown — stopping a worker', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  // BullMQ ignores a force close once a graceful one has started: the second call returns the
  // first, still-pending close, and the lock-renewal timer keeps running. The first close the
  // worker sees must therefore be the forced one, which is why the wait for active jobs is `pause`.
  it('pauses, then closes gracefully, and forces nothing when the worker drains in time', async () => {
    const order: string[] = []
    const pause = jest.fn().mockImplementation(() => {
      order.push('pause')
      return Promise.resolve()
    })
    const close = jest.fn().mockImplementation((force?: boolean) => {
      order.push(force === true ? 'close(true)' : 'close()')
      return Promise.resolve()
    })
    const { lifecycle } = makeLifecycle({
      workers: new Map([['email', makeWorker(close, pause)]])
    })

    await lifecycle.onModuleDestroy()

    expect(order).toEqual(['pause', 'close()'])
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('makes close(true) the FIRST and only close when the active job outlives the budget', async () => {
    jest.useFakeTimers()
    const pause = jest.fn().mockReturnValue(new Promise(() => undefined))
    const close = jest.fn().mockResolvedValue(undefined)
    const { lifecycle } = makeLifecycle({
      workers: new Map([['stuck', makeWorker(close, pause)]]),
      resolved: makeResolved({ drainTimeoutMs: 3000 })
    })

    const pending = lifecycle.onModuleDestroy()
    // Heard now, so an assertion that fails before the await cannot leave a rejection unhandled.
    void pending.catch(() => undefined)
    await jest.advanceTimersByTimeAsync(2999)
    expect(close).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(1)
    await pending

    expect(close.mock.calls).toEqual([[true]])
  })

  // A handler that settles after the budget would let BullMQ's pause reopen the blocking connection.
  it('marks a worker it stops without draining as abandoned, and no other', async () => {
    jest.useFakeTimers()
    const stuck = makeWorker(
      jest.fn().mockResolvedValue(undefined),
      jest.fn().mockReturnValue(new Promise(() => undefined))
    )
    const drained = makeWorker(jest.fn().mockResolvedValue(undefined))
    const { lifecycle } = makeLifecycle({
      workers: new Map([
        ['stuck', stuck],
        ['drained', drained]
      ]),
      resolved: makeResolved({ drainTimeoutMs: 1000 })
    })

    const pending = lifecycle.onModuleDestroy()
    await jest.advanceTimersByTimeAsync(1000)
    await pending

    expect(isAbandoned(stuck)).toBe(true)
    expect(isAbandoned(drained)).toBe(false)
  })

  it('stops a worker whose pause fails the same way, with the real cause in the log', async () => {
    const pauseError = new Error('Connection is closed.')
    const pause = jest.fn().mockRejectedValue(pauseError)
    const close = jest.fn().mockResolvedValue(undefined)
    const { lifecycle } = makeLifecycle({
      workers: new Map([['email', makeWorker(close, pause)]])
    })

    await lifecycle.onModuleDestroy()

    expect(close.mock.calls).toEqual([[true]])
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'QUEUE_WORKER_CLOSE_FAILED', err: pauseError })
    )
  })

  it('does not let a forced close that never settles hold the shutdown for more than a second', async () => {
    jest.useFakeTimers()
    const pause = jest.fn().mockReturnValue(new Promise(() => undefined))
    const close = jest.fn().mockReturnValue(new Promise(() => undefined))
    const { lifecycle } = makeLifecycle({
      workers: new Map([['stuck', makeWorker(close, pause)]]),
      resolved: makeResolved({ drainTimeoutMs: 2000 })
    })

    let done = false
    const pending = lifecycle.onModuleDestroy().then(() => {
      done = true
    })
    // Heard now, so an assertion that fails before the await cannot leave a rejection unhandled.
    void pending.catch(() => undefined)
    await jest.advanceTimersByTimeAsync(2000)
    expect(done).toBe(false)
    await jest.advanceTimersByTimeAsync(1000)
    await pending

    expect(done).toBe(true)
  })

  it('names what was stopped without claiming a force that BullMQ would ignore', async () => {
    jest.useFakeTimers()
    const pause = jest.fn().mockReturnValue(new Promise(() => undefined))
    const { lifecycle } = makeLifecycle({
      workers: new Map([['stuck', makeWorker(jest.fn().mockResolvedValue(undefined), pause)]]),
      resolved: makeResolved({ drainTimeoutMs: 1000 })
    })

    const pending = lifecycle.onModuleDestroy()
    await jest.advanceTimersByTimeAsync(1000)
    await pending

    const lines = loggedMessages(warnSpy)
    expect(lines.some((line) => line.includes('forcing close'))).toBe(false)
    expect(
      lines.some((line) => line.includes('is stopped without waiting for its in-flight job'))
    ).toBe(true)
  })
})

describe('QueueLifecycle shutdown — one overall budget', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  /** A worker whose graceful close never settles; a force close succeeds. */
  function stuckWorker(): Worker {
    return makeWorker(
      jest
        .fn()
        .mockImplementation((force?: boolean) =>
          force === true ? Promise.resolve() : new Promise<void>(() => undefined)
        )
    )
  }

  // Four stuck workers used to cost four budgets, because each was drained after the last.
  it('finishes within one drain budget however many workers are stuck, with every connection released', async () => {
    jest.useFakeTimers()
    const names = ['a', 'b', 'c', 'd']
    const quit = jest.fn().mockResolvedValue('OK')
    const { lifecycle } = makeLifecycle({
      workers: new Map(names.map((name) => [name, stuckWorker()])),
      workerConnections: new Map(names.map((name) => [name, makeConnection(quit, jest.fn())])),
      resolved: makeResolved({ drainTimeoutMs: 2000 })
    })

    let done = false
    const pending = lifecycle.onModuleDestroy().then(() => {
      done = true
    })
    await jest.advanceTimersByTimeAsync(2000)
    await pending

    expect(done).toBe(true)
    expect(warnSpy).toHaveBeenCalledTimes(4)
    expect(quit).toHaveBeenCalledTimes(4)
  })

  it('does not force a worker that closes inside the budget', async () => {
    jest.useFakeTimers()
    const close = jest.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, 1000)
        })
    )
    const { lifecycle } = makeLifecycle({
      workers: new Map([['slowish', makeWorker(close)]]),
      resolved: makeResolved({ drainTimeoutMs: 5000 })
    })

    const pending = lifecycle.onModuleDestroy()
    await jest.advanceTimersByTimeAsync(1000)
    await pending

    expect(warnSpy).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
    expect(close).not.toHaveBeenCalledWith(true)
  })

  it('forces a stuck worker exactly when the budget runs out, not before', async () => {
    jest.useFakeTimers()
    const close = jest
      .fn()
      .mockImplementation((force?: boolean) =>
        force === true ? Promise.resolve() : new Promise<void>(() => undefined)
      )
    const { lifecycle } = makeLifecycle({
      workers: new Map([['stuck', makeWorker(close)]]),
      resolved: makeResolved({ drainTimeoutMs: 3000 })
    })

    const pending = lifecycle.onModuleDestroy()
    // Heard now, so an assertion that fails before the await cannot leave a rejection unhandled.
    void pending.catch(() => undefined)
    await jest.advanceTimersByTimeAsync(2999)
    expect(close).not.toHaveBeenCalledWith(true)
    await jest.advanceTimersByTimeAsync(1)
    await pending

    expect(close).toHaveBeenCalledWith(true)
  })

  it('does not let a worker that closes in time wait on one that does not', async () => {
    jest.useFakeTimers()
    const fast = jest.fn<Promise<void>, []>().mockResolvedValue(undefined)
    const { lifecycle } = makeLifecycle({
      workers: new Map([
        ['stuck', stuckWorker()],
        ['fast', makeWorker(fast)]
      ]),
      resolved: makeResolved({ drainTimeoutMs: 5000 })
    })

    const pending = lifecycle.onModuleDestroy()
    // Heard now, so an assertion that fails before the await cannot leave a rejection unhandled.
    void pending.catch(() => undefined)
    await jest.advanceTimersByTimeAsync(0)

    expect(fast).toHaveBeenCalledTimes(1)
    await jest.advanceTimersByTimeAsync(5000)
    await pending
  })

  // Once the workers used the budget, a connection whose QUIT never answers must not add a wait.
  it('disconnects a connection that does not quit within what is left of the budget', async () => {
    jest.useFakeTimers()
    const quit = jest.fn().mockReturnValue(new Promise(() => undefined))
    const disconnect = jest.fn()
    const { lifecycle } = makeLifecycle({
      workers: new Map([['stuck', stuckWorker()]]),
      workerConnections: new Map([['stuck', makeConnection(quit, disconnect)]]),
      resolved: makeResolved({ drainTimeoutMs: 3000 })
    })

    const pending = lifecycle.onModuleDestroy()
    await jest.advanceTimersByTimeAsync(3000)
    // What is left of the budget is zero, so the connection step gives up after one timer tick.
    await jest.advanceTimersByTimeAsync(1)
    await pending

    expect(disconnect).toHaveBeenCalledTimes(1)
  })

  it('abandons a queue-events close that never settles once the budget is spent', async () => {
    jest.useFakeTimers()
    const close = jest.fn().mockReturnValue(new Promise(() => undefined))
    const { lifecycle } = makeLifecycle({
      events: new Map([['q', makeQueueEvents(close)]]),
      resolved: makeResolved({ drainTimeoutMs: 1000 })
    })

    const pending = lifecycle.onModuleDestroy()
    await jest.advanceTimersByTimeAsync(1000)
    await jest.advanceTimersByTimeAsync(1)
    await pending

    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('QueueLifecycle shutdown — why a worker was forced', () => {
  it('tells a close that failed apart from a drain that timed out', async () => {
    // A close() that rejects with a real error (Redis went away during shutdown) is not a drain
    // that ran out of budget; calling it one sends the operator after the wrong cause. The worker
    // is still force-closed, and the log carries the real reason.
    const closeError = new Error('Connection is closed.')
    const close = jest
      .fn()
      .mockImplementation((force?: boolean) =>
        force === true ? Promise.resolve() : Promise.reject(closeError)
      )
    const { lifecycle } = makeLifecycle({
      workers: new Map([['email', makeWorker(close)]]),
      resolved: makeResolved({ drainTimeoutMs: 5000 })
    })

    await closeApp(lifecycle)

    expect(close).toHaveBeenCalledWith(true)
    const lines = loggedMessages(warnSpy)
    // The real reason is the error the event carries, never text in the message.
    expect(loggedEvents(warnSpy)[0]).toMatchObject({ err: closeError })
    expect(lines.join('\n')).not.toContain('Connection is closed.')
    expect(lines.some((line) => line.includes('"email"'))).toBe(true)
    expect(lines.some((line) => line.includes('failed to close'))).toBe(true)
    expect(
      lines.some((line) =>
        line.includes(
          'it is stopped without waiting for its in-flight job, which becomes stalled and is retried'
        )
      )
    ).toBe(true)
    expect(lines.some((line) => line.includes('drain budget'))).toBe(false)
    expect(loggedEvents(warnSpy).map((logged) => logged.event)).toEqual([
      'QUEUE_WORKER_CLOSE_FAILED'
    ])
    expect(loggedEvents(warnSpy)[0]).toMatchObject({ queue: 'email' })
    expect(logSpy).toHaveBeenCalledWith(saying('1 worker(s) stopped without draining'))
  })
})

describe('QueueLifecycle shutdown — conditional drain', () => {
  it('drains every cached queue when drainOnShutdown is enabled', async () => {
    // drainOnShutdown removes waiting/delayed jobs; the swallowed drain error is tolerated.
    const queueClose = jest.fn().mockResolvedValue(undefined)
    const queueDrain = jest.fn().mockRejectedValue(new Error('drain failed'))
    const { lifecycle, queuesCloseAll } = makeLifecycle({
      queues: new Map([['email', makeQueue(queueClose, queueDrain)]]),
      resolved: makeResolved({ drainOnShutdown: true })
    })

    await expect(closeApp(lifecycle)).resolves.toBeUndefined()
    expect(queueDrain).toHaveBeenCalledTimes(1)
    // Draining precedes closing, and closing is delegated to the service.
    expect(queuesCloseAll).toHaveBeenCalledTimes(1)
  })

  it('warns, naming the queue and the cause, when a drain fails, and carries on', async () => {
    // drainOnShutdown promises the waiting jobs are removed; a drain that fails leaves them in
    // Redis, so that has to be visible, while the rest of the shutdown must still run.
    const queueClose = jest.fn().mockResolvedValue(undefined)
    const drainError = new Error('drain failed')
    const queueDrain = jest.fn().mockRejectedValue(drainError)
    const { lifecycle, queuesCloseAll, connectionDestroy } = makeLifecycle({
      queues: new Map([['email', makeQueue(queueClose, queueDrain)]]),
      resolved: makeResolved({ drainOnShutdown: true })
    })

    await closeApp(lifecycle)

    const lines = loggedMessages(warnSpy)
    expect(lines.some((line) => line.includes('"email"'))).toBe(true)
    expect(lines.join('\n')).not.toContain('drain failed')
    expect(lines.some((line) => line.includes('drainOnShutdown'))).toBe(true)
    expect(loggedEvents(warnSpy)).toEqual([
      expect.objectContaining({ event: 'QUEUE_DRAIN_FAILED', queue: 'email', err: drainError })
    ])
    expect(queuesCloseAll).toHaveBeenCalledTimes(1)
    expect(connectionDestroy).toHaveBeenCalledTimes(1)
  })

  it('stays silent when every drain succeeds', async () => {
    // The warning is for a failure only.
    const queueDrain = jest.fn().mockResolvedValue(undefined)
    const { lifecycle } = makeLifecycle({
      queues: new Map([['email', makeQueue(jest.fn().mockResolvedValue(undefined), queueDrain)]]),
      resolved: makeResolved({ drainOnShutdown: true })
    })

    await closeApp(lifecycle)

    expect(queueDrain).toHaveBeenCalledTimes(1)
    expect(warnSpy).not.toHaveBeenCalled()
  })
})

describe('QueueLifecycle shutdown — error resilience', () => {
  it('swallows failures from every teardown step and disconnects on a failed quit', async () => {
    // One failing step must never abort the rest of the ordered sequence.
    const workerClose = jest.fn().mockResolvedValue(undefined)
    const eventsClose = jest.fn().mockRejectedValue(new Error('events close failed'))
    const workerDisconnect = jest.fn()
    const workerQuit = jest.fn().mockRejectedValue(new Error('quit failed'))
    const queueClose = jest.fn().mockResolvedValue(undefined)
    const queueDrain = jest.fn().mockResolvedValue(undefined)
    const queuesCloseAll = jest.fn().mockRejectedValue(new Error('queues close failed'))
    const flowDestroy = jest.fn().mockRejectedValue(new Error('flow close failed'))
    const connectionDestroy = jest.fn().mockRejectedValue(new Error('connection teardown failed'))

    const { lifecycle } = makeLifecycle({
      workers: new Map([['email', makeWorker(workerClose)]]),
      workerConnections: new Map([['email', makeConnection(workerQuit, workerDisconnect)]]),
      events: new Map([['email', makeQueueEvents(eventsClose)]]),
      queues: new Map([['email', makeQueue(queueClose, queueDrain)]]),
      queuesCloseAll,
      flowDestroy,
      connectionDestroy
    })

    await expect(closeApp(lifecycle)).resolves.toBeUndefined()
    expect(eventsClose).toHaveBeenCalledTimes(1)
    expect(workerDisconnect).toHaveBeenCalledTimes(1)
    expect(flowDestroy).toHaveBeenCalledTimes(1)
    expect(queuesCloseAll).toHaveBeenCalledTimes(1)
    expect(connectionDestroy).toHaveBeenCalledTimes(1)
  })
})

describe('QueueLifecycle shutdown — the two hooks', () => {
  /** Build a lifecycle whose every step records its name in `order`. */
  function makeRecording(drainOnShutdown = false): ReturnType<typeof makeLifecycle> {
    const step = (name: string): jest.Mock =>
      jest.fn().mockImplementation(() => {
        order.push(name)
        return Promise.resolve()
      })
    return makeLifecycle({
      workers: new Map([['email', makeWorker(step('worker'))]]),
      workerConnections: new Map([['email', makeConnection(step('worker-conn'), jest.fn())]]),
      events: new Map([['email', makeQueueEvents(step('events'))]]),
      eventConnections: new Map([['email', makeConnection(step('event-conn'), jest.fn())]]),
      queues: new Map([['email', makeQueue(jest.fn(), step('drain'))]]),
      queuesCloseAll: step('queue'),
      flowDestroy: step('flow'),
      connectionDestroy: step('connection'),
      resolved: makeResolved({ drainOnShutdown })
    })
  }

  it('onModuleDestroy stops consumption and leaves every producer-side resource open', async () => {
    // A request still being served can enqueue after this hook returns, so the queues, the flow
    // producer and the Queue-role connection must all still be open when it does.
    const { lifecycle } = makeRecording(true)

    await lifecycle.onModuleDestroy()

    expect(order).toEqual(['worker', 'events', 'worker-conn', 'event-conn'])
    expect(logSpy).not.toHaveBeenCalled()
  })

  it('onApplicationShutdown releases the producer side, draining first when asked', async () => {
    // Draining needs the queues open, so it precedes the close; the connection goes last.
    const { lifecycle } = makeRecording(true)
    await lifecycle.onModuleDestroy()
    order.length = 0

    await lifecycle.onApplicationShutdown()

    expect(order).toEqual(['drain', 'flow', 'queue', 'connection'])
  })

  it('onApplicationShutdown does not drain unless drainOnShutdown is set', async () => {
    // The default is production-safe: waiting jobs are left in Redis.
    const { lifecycle } = makeRecording(false)
    await lifecycle.onModuleDestroy()
    order.length = 0

    await lifecycle.onApplicationShutdown()

    expect(order).toEqual(['flow', 'queue', 'connection'])
  })

  it('logs one total that spans both hooks and carries the forced-worker count', async () => {
    // The summary must cover the time spent between the hooks (the HTTP server stopping) and the
    // workers that had to be force-closed in the first one.
    jest.useFakeTimers()
    jest.setSystemTime(1_000)
    const close = jest
      .fn()
      .mockImplementation((force?: boolean) =>
        force === true ? Promise.resolve() : Promise.reject(new Error('close failed'))
      )
    const { lifecycle } = makeLifecycle({ workers: new Map([['email', makeWorker(close)]]) })

    await lifecycle.onModuleDestroy()
    jest.setSystemTime(1_500)
    await lifecycle.onApplicationShutdown()

    expect(logSpy).toHaveBeenCalledTimes(1)
    expect(logSpy).toHaveBeenCalledWith({
      event: 'QUEUE_SHUTDOWN_COMPLETE',
      message: 'Queue shutdown complete in 500ms (1 worker(s) stopped without draining)',
      durationMs: 500,
      forcedWorkers: 1
    })
    jest.useRealTimers()
  })

  it('onApplicationShutdown still releases everything when onModuleDestroy never ran', async () => {
    // A context can reach the shutdown hook without the destroy hook having completed; the
    // release must not depend on state the first hook sets.
    jest.useFakeTimers()
    jest.setSystemTime(1_000)
    const { lifecycle, flowDestroy, queuesCloseAll, connectionDestroy } = makeLifecycle({})

    await lifecycle.onApplicationShutdown()

    expect(flowDestroy).toHaveBeenCalledTimes(1)
    expect(queuesCloseAll).toHaveBeenCalledTimes(1)
    expect(connectionDestroy).toHaveBeenCalledTimes(1)
    expect(logSpy).toHaveBeenCalledWith({
      event: 'QUEUE_SHUTDOWN_COMPLETE',
      message: 'Queue shutdown complete in 0ms (0 worker(s) stopped without draining)',
      durationMs: 0,
      forcedWorkers: 0
    })
    jest.useRealTimers()
  })
})
