/**
 * @fileoverview The module boots inside a code-first GraphQL application. `@nestjs/graphql` walks
 * every provider instance and reads `instance.constructor`, so an options value with no
 * `constructor` stops the host from starting.
 * @layer server/module
 */

import { EventEmitter } from 'node:events'
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo'
import { Injectable, Module, type DynamicModule, type INestApplication } from '@nestjs/common'
import { ModulesContainer, NestFactory } from '@nestjs/core'
import { GraphQLModule, Query, Resolver } from '@nestjs/graphql'
import type { Redis } from 'ioredis'
import { BYMAX_QUEUE_OPTIONS } from './bymax-queue.constants'
import { BymaxQueueModule } from './bymax-queue.module'
import type {
  BymaxQueueModuleOptions,
  BymaxQueueOptionsFactory
} from './interfaces/queue-module-options.interface'

/** A client the module accepts as the host's own, which opens no socket. */
function hostClient(): Redis {
  return Object.assign(new EventEmitter(), {
    status: 'ready',
    options: {},
    ping: (): Promise<string> => Promise.resolve('PONG'),
    disconnect: (): void => undefined,
    duplicate: (): object =>
      Object.assign(new EventEmitter(), {
        options: { maxRetriesPerRequest: null },
        disconnect: (): void => undefined
      })
  }) as unknown as Redis
}

const options = (): BymaxQueueModuleOptions => ({ connection: { client: hostClient() } })

@Resolver()
class PingResolver {
  @Query(() => String)
  ping(): string {
    return 'pong'
  }
}

@Injectable()
class OptionsFactory implements BymaxQueueOptionsFactory {
  createQueueOptions(): BymaxQueueModuleOptions {
    return options()
  }
}

@Module({ providers: [OptionsFactory], exports: [OptionsFactory] })
class FactoryModule {}

const registrations: [string, () => DynamicModule][] = [
  ['forRoot', (): DynamicModule => BymaxQueueModule.forRoot(options())],
  [
    'forRootAsync useFactory',
    (): DynamicModule => BymaxQueueModule.forRootAsync({ useFactory: options })
  ],
  [
    'forRootAsync useClass',
    (): DynamicModule => BymaxQueueModule.forRootAsync({ useClass: OptionsFactory })
  ],
  [
    'forRootAsync useExisting',
    (): DynamicModule =>
      BymaxQueueModule.forRootAsync({ imports: [FactoryModule], useExisting: OptionsFactory })
  ]
]

/** Boot a host that registers the queue module beside a code-first GraphQL schema. */
async function bootHost(queue: DynamicModule): Promise<INestApplication> {
  @Module({
    imports: [
      queue,
      GraphQLModule.forRoot<ApolloDriverConfig>({
        driver: ApolloDriver,
        autoSchemaFile: true,
        playground: false
      })
    ],
    providers: [PingResolver]
  })
  class Host {}

  const app = await NestFactory.create(Host, {
    logger: false,
    abortOnError: false
  })
  await app.listen(0, '127.0.0.1')
  return app
}

/** The tokens of the providers whose instance is an object with no `constructor`. */
function providersWithoutConstructor(app: INestApplication): string[] {
  return [...app.get(ModulesContainer).values()].flatMap((module) =>
    [...module.providers]
      .filter(([, { instance }]) => typeof instance === 'object' && instance !== null)
      .filter(([, { instance }]) => Reflect.get(instance as object, 'constructor') === undefined)
      .map(([token]) => String(token))
  )
}

describe('a code-first GraphQL host', () => {
  it.each(registrations)('boots with %s and answers a query', async (_form, register) => {
    // The host starts, so every provider the module registers survives the schema explorers.
    const app = await bootHost(register())
    try {
      const response = await fetch(`${await app.getUrl()}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ ping }' })
      })
      expect(await response.json()).toEqual({ data: { ping: 'pong' } })
      expect(providersWithoutConstructor(app)).toEqual([])
    } finally {
      await app.close()
    }
  })

  it('injects async options that still inherit nothing and list no constructor', async () => {
    // The value gains an own `constructor` only: not enumerable, and still prototype-less.
    const app = await bootHost(BymaxQueueModule.forRootAsync({ useFactory: options }))
    try {
      const injected = app.get<object>(BYMAX_QUEUE_OPTIONS)
      expect(Object.getPrototypeOf(injected)).toBeNull()
      expect(Reflect.getOwnPropertyDescriptor(injected, 'constructor')).toEqual({
        value: Object,
        enumerable: false,
        writable: false,
        configurable: false
      })
      expect(Object.keys(injected)).toEqual(['connection'])
    } finally {
      await app.close()
    }
  })

  it('replaces a `constructor` the host put in its async options, and hides it', async () => {
    // A value-only define would keep the flags of the copied key, leaving it enumerable. No GraphQL
    // here: the host's object also sits on Nest's own options token, which this module does not build.
    const hosted = (): BymaxQueueModuleOptions => Object.assign(options(), { constructor: 'host' })
    @Module({ imports: [BymaxQueueModule.forRootAsync({ useFactory: hosted })] })
    class Host {}
    const app = await NestFactory.createApplicationContext(Host, {
      logger: false,
      abortOnError: false
    })
    try {
      const injected = app.get<object>(BYMAX_QUEUE_OPTIONS)
      expect(Reflect.getOwnPropertyDescriptor(injected, 'constructor')).toEqual({
        value: Object,
        enumerable: false,
        writable: false,
        configurable: false
      })
      expect(Object.keys(injected)).toEqual(['connection'])
    } finally {
      await app.close()
    }
  })
})
