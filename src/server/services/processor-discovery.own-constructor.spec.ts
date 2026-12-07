/**
 * @fileoverview Discovery registers a `@Processor` only for a value with the class's prototype in
 * its chain, whatever the value says its `constructor` is.
 * @layer server/services
 */

import 'reflect-metadata'
import { Logger } from '@nestjs/common'
import { DiscoveryModule, type DiscoveryService } from '@nestjs/core'
import type { InstanceWrapper } from '@nestjs/core/injector/instance-wrapper'
import { Test } from '@nestjs/testing'
import { ProcessorDiscoveryService } from './processor-discovery.service'
import { WorkerRegistry } from './worker-registry.service'
import { QueueEventsRegistry } from './queue-events-registry.service'
import { Processor } from '../decorators/processor.decorator'
import { Process } from '../decorators/process.decorator'
import { present } from '../../../test/tooling/present'
import { loggedEvents } from '../utils/log-lines'
import { singletonWrapper } from '../../../test/tooling/singleton-wrapper'

@Processor('named', { concurrency: 1 })
class NamedProcessor {
  @Process()
  handle(): Promise<void> {
    return Promise.resolve()
  }
}

/** Run discovery over the given provider values and return the `register` mock. */
function discover(...instances: object[]): jest.Mock {
  const register = jest.fn().mockReturnValue({ on: jest.fn() })
  const discovery = {
    getProviders: (): InstanceWrapper[] => instances.map(singletonWrapper)
  }
  new ProcessorDiscoveryService(
    discovery as unknown as DiscoveryService,
    { register } as unknown as WorkerRegistry,
    {} as QueueEventsRegistry
  ).onModuleInit()
  return register
}

// The library warns about a provider it leaves unregistered; every test here reads that line or
// keeps it out of the run's output.
let warn: jest.SpyInstance

beforeEach(() => {
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  warn.mockRestore()
})

describe('ProcessorDiscoveryService — a value naming a @Processor class as its constructor', () => {
  const impostor = { constructor: NamedProcessor, handle: jest.fn() }

  it('is not registered as that processor', () => {
    expect(discover(impostor)).not.toHaveBeenCalled()
  })

  it('does not count as a second processor beside a real instance', () => {
    expect(discover(impostor, new NamedProcessor())).toHaveBeenCalledTimes(1)
  })

  it('leaves an object built on the class prototype registered, as an instance is', () => {
    const built = Object.create(NamedProcessor.prototype) as object
    expect(discover(built)).toHaveBeenCalledTimes(1)
  })

  it('is not claimed by a class whose Symbol.hasInstance answers true', () => {
    @Processor('claims', { concurrency: 1 })
    class Claims {
      static [Symbol.hasInstance](): boolean {
        return true
      }
    }
    expect(discover({ constructor: Claims })).not.toHaveBeenCalled()
  })

  it('keeps a real instance of a class whose Symbol.hasInstance answers false', () => {
    @Processor('denies', { concurrency: 1 })
    class Denies {
      static [Symbol.hasInstance](): boolean {
        return false
      }
    }
    expect(discover(new Denies())).toHaveBeenCalledTimes(1)
  })

  it('registers what a useFactory builds on the class prototype', async () => {
    const register = jest.fn().mockReturnValue({ on: jest.fn() })
    const moduleRef = await Test.createTestingModule({
      imports: [DiscoveryModule],
      providers: [
        ProcessorDiscoveryService,
        { provide: WorkerRegistry, useValue: { register } },
        { provide: QueueEventsRegistry, useValue: {} },
        {
          provide: 'BUILT',
          useFactory: (): object => Object.create(NamedProcessor.prototype) as object
        }
      ]
    }).compile()
    await moduleRef.init()
    expect(register).toHaveBeenCalledTimes(1)
    await moduleRef.close()
  })

  it.each([
    ['Object.prototype.isPrototypeOf', Object.prototype, 'isPrototypeOf'],
    ['Reflect.apply', Reflect, 'apply']
  ])('keeps its answer when %s is replaced after load', (_name, holder, key) => {
    const original = present(Object.getOwnPropertyDescriptor(holder, key))
    Object.defineProperty(holder, key, { ...original, value: () => true })
    let register: jest.Mock
    try {
      register = discover({ constructor: NamedProcessor })
    } finally {
      Object.defineProperty(holder, key, original)
    }
    expect(register).not.toHaveBeenCalled()
  })

  it('ignores a constructor property that is a function with no prototype', () => {
    // Such a function has no prototype to ask, so only a class carrying @Processor may be tested.
    expect(discover({ constructor: (): void => undefined })).not.toHaveBeenCalled()
  })
})

describe('ProcessorDiscoveryService — a provider left unregistered is reported', () => {
  it('warns once, naming the queue, for a value whose constructor names a @Processor class', () => {
    discover({ constructor: NamedProcessor })

    const [line, ...rest] = loggedEvents(warn)
    expect(rest).toEqual([])
    expect(line).toMatchObject({ event: 'QUEUE_PROCESSOR_NOT_REGISTERED', queue: 'named' })
    expect(line?.message).toContain('the @Processor class of queue "named" as its constructor')
    expect(line?.message).toContain('so no worker was registered for it')
    expect(line?.message).toContain('WorkerRegistry.register()')
  })

  it('warns for each such provider', () => {
    discover({ constructor: NamedProcessor }, { constructor: NamedProcessor })

    expect(loggedEvents(warn)).toHaveLength(2)
  })

  // Nest lists one wrapper per token, so a `useExisting` alias lists the same object again.
  it('warns once for one such value listed under two tokens', () => {
    const wrapper = { constructor: NamedProcessor }

    const register = discover(wrapper, wrapper)

    expect(loggedEvents(warn)).toHaveLength(1)
    expect(register).not.toHaveBeenCalled()
  })

  it('warns for a class whose Symbol.hasInstance answers true, which is not asked', () => {
    @Processor('claims', { concurrency: 1 })
    class Claims {
      static [Symbol.hasInstance](): boolean {
        return true
      }
    }

    discover({ constructor: Claims })

    expect(loggedEvents(warn).map((line) => line.queue)).toEqual(['claims'])
  })

  it('stays silent for a registered instance', () => {
    discover(new NamedProcessor())

    expect(loggedEvents(warn)).toEqual([])
  })

  it('stays silent for an object built on the prototype', () => {
    discover(Object.create(NamedProcessor.prototype) as object)

    expect(loggedEvents(warn)).toEqual([])
  })

  it('stays silent for values that name no @Processor class', () => {
    discover({ constructor: (): void => undefined }, Object.create(null) as object, {})

    expect(loggedEvents(warn)).toEqual([])
  })

  it('stays silent for the alias of an instance that is already registered', () => {
    const instance = new NamedProcessor()

    discover(instance, instance)

    expect(loggedEvents(warn)).toEqual([])
  })
})
