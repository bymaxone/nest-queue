/**
 * @fileoverview Unit tests that the registry hears an outcome hook's rejection without the global
 * `Promise` binding: a host that replaced it after load, with a subclass that counts what it builds,
 * is asked for nothing, and the rejection is still logged as the observer failing.
 * @layer server/observability
 */

import { Logger } from '@nestjs/common'
import { loggedEvents } from '../utils/log-lines'
import { QueueObserverRegistry } from './queue-observer'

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

/** Let the microtasks of a rejected hook run out. */
async function settle(): Promise<void> {
  await new GLOBAL_PROMISE<void>((resolve) => setImmediate(resolve))
}

describe('QueueObserverRegistry outcome hooks under a replaced global Promise', () => {
  it.each(['jobFinished', 'jobFailedWithoutRun'] as const)(
    'builds nothing from the binding when %s rejects, and still logs the observer failing',
    async (hook) => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const registry = new QueueObserverRegistry()
      registry.register({
        [hook]: async (): Promise<void> => {
          await GLOBAL_PROMISE.resolve()
          throw new Error('rejected by the observer')
        }
      })
      const counting = countGlobalBuilds()

      if (hook === 'jobFinished') {
        registry.jobFinished({ queue: 'q', outcome: 'completed', durationSeconds: 0 })
      } else {
        registry.jobFailedWithoutRun({ queue: 'q' })
      }
      const builtByTheCall = counting.built()
      globalThis.Promise = GLOBAL_PROMISE
      await settle()

      expect(builtByTheCall).toBe(0)
      expect(loggedEvents(warn).map((logged) => logged.event)).toEqual(['QUEUE_OBSERVER_FAILED'])
    }
  )
})
