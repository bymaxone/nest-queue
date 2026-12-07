/**
 * @fileoverview Discovery refuses a `@Processor` that is not a singleton. Nest holds no usable
 * instance for a request or transient provider at start, so its jobs would run with every injected
 * dependency undefined.
 * @layer server/services
 */

import 'reflect-metadata'
import { Inject, Injectable, Scope, type Provider } from '@nestjs/common'
import { DiscoveryModule } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import { ProcessorDiscoveryService } from './processor-discovery.service'
import { WorkerRegistry } from './worker-registry.service'
import { QueueEventsRegistry } from './queue-events-registry.service'
import { Processor } from '../decorators/processor.decorator'
import { Process } from '../decorators/process.decorator'
import { QueueException } from '../errors/queue-exception'

@Injectable()
class Mailer {}

@Injectable({ scope: Scope.REQUEST })
class RequestContext {}

@Injectable({ scope: Scope.TRANSIENT })
class Formatter {}

/** A processor class for `queueName`, injecting `dependency`, in the given scope. */
function processorOf(queueName: string, dependency: object, scope?: Scope): Provider {
  @Processor(queueName, { concurrency: 1 })
  @Injectable(scope === undefined ? {} : { scope })
  class ScopedProcessor {
    constructor(@Inject(dependency as typeof Mailer) readonly dependency: object) {}

    @Process()
    handle(): Promise<void> {
      return Promise.resolve()
    }
  }
  return ScopedProcessor
}

/** Boot a real module holding the providers, and return the `register` mock. */
async function boot(...providers: Provider[]): Promise<jest.Mock> {
  const register = jest.fn().mockReturnValue({ on: jest.fn() })
  const app = await Test.createTestingModule({
    imports: [DiscoveryModule],
    providers: [
      ProcessorDiscoveryService,
      { provide: WorkerRegistry, useValue: { register } },
      { provide: QueueEventsRegistry, useValue: {} },
      ...providers
    ]
  }).compile()
  try {
    await app.init()
  } finally {
    await app.close()
  }
  return register
}

describe('ProcessorDiscoveryService — a processor that is not a singleton', () => {
  it.each([
    ['request', 'request', [Mailer, processorOf('request', Mailer, Scope.REQUEST)]],
    ['transient', 'transient', [Mailer, processorOf('transient', Mailer, Scope.TRANSIENT)]],
    [
      'bubbled to request by a dependency',
      'request',
      [RequestContext, processorOf('bubbled', RequestContext)]
    ]
  ])('stops the start of a %s processor', async (_label, scope, providers) => {
    // Registering it would run jobs on an instance whose constructor never ran.
    const refused = await boot(...providers).then(
      () => undefined,
      (error: unknown) => error
    )
    expect(refused).toBeInstanceOf(QueueException)
    expect((refused as QueueException).getResponse()).toMatchObject({
      error: {
        code: 'queue.worker_registration_failed',
        details: {
          processor: 'ScopedProcessor',
          scope,
          reason: 'a @Processor must be a singleton provider'
        }
      }
    })
  })

  it.each([
    ['a singleton dependency', Mailer],
    ['a transient dependency', Formatter]
  ])('registers a singleton processor with %s', async (_label, dependency) => {
    // A singleton keeps its own instance of a transient dependency, so it is still built at start.
    const register = await boot(dependency, processorOf('singleton', dependency))
    expect(register).toHaveBeenCalledTimes(1)
  })
})
