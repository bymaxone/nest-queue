/**
 * @fileoverview Unit tests that the dispatcher's refusal of an unrouted job, and the listener that
 * hears a failing event handler, are built without the global `Promise` binding: a host that
 * replaced it after load, with a subclass that counts what it builds, is asked for nothing, and the
 * refusal and the failure still reach the caller and the log.
 * @layer server/services
 */

import 'reflect-metadata'
import { Logger } from '@nestjs/common'
import type { DiscoveryService } from '@nestjs/core'
import type { InstanceWrapper } from '@nestjs/core/injector/instance-wrapper'
import type { Job, Worker } from 'bullmq'
import { loggedEvents } from '../utils/log-lines'
import { ProcessorDiscoveryService } from './processor-discovery.service'
import type { WorkerRegistry } from './worker-registry.service'
import type { QueueEventsRegistry } from './queue-events-registry.service'
import { Processor } from '../decorators/processor.decorator'
import { Process } from '../decorators/process.decorator'
import { OnWorkerEvent } from '../decorators/on-worker-event.decorator'

/** The binding as the host found it, put back after each test. */
const GLOBAL_PROMISE = globalThis.Promise

afterEach(() => {
  globalThis.Promise = GLOBAL_PROMISE
  jest.restoreAllMocks()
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

/** A worker stand-in that records the listeners it is given. */
type Listening = jest.Mock<unknown, [string, (...args: unknown[]) => unknown]>

/** Wire `processor` and return the `on` the worker was given its listeners through. */
function bind(processor: object): Listening {
  const on: Listening = jest.fn<unknown, [string, (...args: unknown[]) => unknown]>()
  new ProcessorDiscoveryService(
    {
      getProviders: () => [{ instance: processor } as unknown as InstanceWrapper]
    } as unknown as DiscoveryService,
    { register: () => ({ on }) as unknown as Worker } as unknown as WorkerRegistry,
    { getOrCreate: () => ({ on: jest.fn() }) } as unknown as QueueEventsRegistry
  ).onModuleInit()
  return on
}

describe('ProcessorDiscoveryService under a replaced global Promise', () => {
  it('refuses a job no handler is routed to without building from the binding', async () => {
    const service = new ProcessorDiscoveryService(
      { getProviders: () => [] } as unknown as DiscoveryService,
      {} as WorkerRegistry,
      {} as QueueEventsRegistry
    )
    const dispatcher = service.buildDispatcher({}, [])
    const counting = countGlobalBuilds()

    const refused = dispatcher({ name: 'unrouted' } as Job)
    const builtByTheCall = counting.built()
    globalThis.Promise = GLOBAL_PROMISE

    await expect(refused).rejects.toThrow('No handler registered for job name "unrouted"')
    expect(builtByTheCall).toBe(0)
  })

  it('hears a rejecting event handler without building from the binding, and logs it', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    @Processor('email', { concurrency: 1 })
    class RejectingProcessor {
      @Process()
      async handle(): Promise<void> {
        // The job handler is not the subject here.
      }

      @OnWorkerEvent('completed')
      async onCompleted(): Promise<void> {
        await GLOBAL_PROMISE.resolve()
        throw new Error('rejected by the handler')
      }
    }

    const on = bind(new RejectingProcessor())
    const listener = on.mock.calls.find(([event]) => event === 'completed')?.[1]
    const counting = countGlobalBuilds()

    listener?.({ id: '1' })
    const builtByTheCall = counting.built()
    globalThis.Promise = GLOBAL_PROMISE
    await new GLOBAL_PROMISE<void>((resolve) => setImmediate(resolve))

    expect(listener).toBeDefined()
    expect(builtByTheCall).toBe(0)
    expect(loggedEvents(error).map((logged) => logged.event)).toEqual([
      'QUEUE_EVENT_HANDLER_FAILED'
    ])
  })
})
