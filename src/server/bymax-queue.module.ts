/**
 * @fileoverview The root dynamic module, built on ConfigurableModuleBuilder.
 * Registers the connection resolver, queue service, worker registry, queue-events
 * registry, processor discovery, and the graceful-shutdown lifecycle. Maps
 * `isGlobal` to `DynamicModule.global` via `setExtras` (no hand-written
 * `@Global`). Exposes `forRoot` (synchronous) and `forRootAsync`
 * (factory/class/existing) registration with an identical provider graph.
 * @layer server/module
 */

import { defineOwn, descriptorOf, splitField } from './config/read-by-name'
import {
  ConfigurableModuleBuilder,
  type DynamicModule,
  Module,
  type Provider
} from '@nestjs/common'
import { DiscoveryModule } from '@nestjs/core'
import type { Redis } from 'ioredis'
import type { BymaxQueueModuleOptions } from './interfaces/queue-module-options.interface'
import type { QueueConnectionMode } from './interfaces/queue-connection.interface'
import { snapshotOptions } from './config/snapshot-options'
import { guarded } from './config/guarded-read'
import { checkFlag, validateOptions } from './config/validate-options'
import { applyDefaults, type ResolvedQueueOptions } from './config/resolved-options'
import {
  BYMAX_QUEUE_OPTIONS,
  BYMAX_QUEUE_RESOLVED_OPTIONS,
  BYMAX_QUEUE_REDIS_CLIENT,
  BYMAX_QUEUE_CONNECTION_MODE
} from './bymax-queue.constants'
import { ConnectionResolver } from './services/connection-resolver.service'
import { QueueService } from './services/queue.service'
import { FlowService } from './services/flow.service'
import { MetricsService } from './services/metrics.service'
import { WorkerRegistry } from './services/worker-registry.service'
import { QueueEventsRegistry } from './services/queue-events-registry.service'
import { ProcessorDiscoveryService } from './services/processor-discovery.service'
import { QueueLifecycle } from './lifecycle/queue-lifecycle.service'
import { QueueObserverRegistry } from './observability/queue-observer'
import { QueueCapabilityContributor } from './capabilities/queue-capability.contributor'

/** Generated configurable-module artifacts; `forRoot`/`forRootAsync` register the module. */
export const { ConfigurableModuleClass, MODULE_OPTIONS_TOKEN, OPTIONS_TYPE, ASYNC_OPTIONS_TYPE } =
  // The `moduleName` shapes the generated option token's identifier — `BYMAX_QUEUE_MODULE_OPTIONS`,
  // which the module spec asserts by value; emptying the name would degrade it to an opaque
  // `CONFIGURABLE_MODULE_OPTIONS[<hash>]`, so the argument is a caught regression, not a free label.
  new ConfigurableModuleBuilder<BymaxQueueModuleOptions>({ moduleName: 'BymaxQueue' })
    .setClassMethodName('forRoot')
    .setFactoryMethodName('createQueueOptions')
    .setExtras({ isGlobal: true }, (definition, extras) => ({
      ...definition,
      global: extras.isGlobal
    }))
    .build()

/**
 * Root module for the queue library. Use `forRoot` for synchronous registration
 * or `forRootAsync` when the options depend on other modules.
 *
 * @example Synchronous
 * BymaxQueueModule.forRoot({ connection: { url: 'redis://localhost:6379' } })
 * @example Asynchronous (Mode A — bring your own client)
 * BymaxQueueModule.forRootAsync({
 *   inject: [REDIS_CLIENT],
 *   useFactory: (client: Redis) => ({ connection: { client } }),
 * })
 */
/** The fields Nest reads from the options of an asynchronous registration. */
export const REGISTRATION_FIELDS = [
  'imports',
  'inject',
  'provideInjectionTokensFrom',
  'useClass',
  'useExisting',
  'useFactory'
] as const

/**
 * Read the options a host passes to `forRootAsync` once, under a guard, so Nest is handed the copy.
 * An `isGlobal` that is `undefined` is not given, so the module keeps its default; any other value
 * that is not a boolean is refused, as it is in `forRoot`, since `'false'` would read as true.
 */
function readRegistrationOptions(options: typeof ASYNC_OPTIONS_TYPE): typeof ASYNC_OPTIONS_TYPE {
  const read = guarded('the registration options', () =>
    splitField(options, 'isGlobal', REGISTRATION_FIELDS)
  )
  const isGlobal = read.value as boolean | undefined
  checkFlag('isGlobal', isGlobal)
  // The copy has no prototype and `isGlobal` goes into it, never a spread, so Nest reads plainly
  // from an object that holds nothing the host did not give.
  if (isGlobal !== undefined) defineOwn(read.rest, 'isGlobal', isGlobal)
  return read.rest
}

/**
 * Give the prototype-less snapshot the `constructor` that code walking provider instances expects:
 * `@nestjs/graphql` hands it to `Reflect.getMetadata`, which throws on `undefined`. The property is
 * not enumerable, and the snapshot still inherits nothing.
 */
function withOwnConstructor<T extends object>(snapshot: T): T {
  return Object.defineProperty(
    snapshot,
    'constructor',
    descriptorOf({ value: Object, enumerable: false, writable: false, configurable: false })
  )
}

/**
 * The provider of `BYMAX_QUEUE_OPTIONS` for an asynchronous registration. The factory result is read
 * once, here, and validated: the resolved options and the connection resolver both read this snapshot,
 * never the host's object again.
 */
function asyncOptionsProvider(): Provider {
  return {
    provide: BYMAX_QUEUE_OPTIONS,
    useFactory: (opts: BymaxQueueModuleOptions): BymaxQueueModuleOptions => {
      const snapshot = snapshotOptions(opts)
      validateOptions(snapshot)
      return withOwnConstructor(snapshot)
    },
    inject: [MODULE_OPTIONS_TOKEN]
  }
}

/**
 * Root module for the queue library. Use `forRoot` for synchronous registration
 * or `forRootAsync` when the options depend on other modules.
 *
 * @example Synchronous
 * BymaxQueueModule.forRoot({ connection: { url: 'redis://localhost:6379' } })
 * @example Asynchronous (Mode A — bring your own client)
 * BymaxQueueModule.forRootAsync({
 *   inject: [REDIS_CLIENT],
 *   useFactory: (client: Redis) => ({ connection: { client } }),
 * })
 */
@Module({})
export class BymaxQueueModule extends ConfigurableModuleClass {
  /**
   * Synchronous registration. Validates options, resolves defaults, and wires the
   * connection resolver (initialized via async factory), the queue service, the
   * worker registry, the queue-events registry, processor discovery, and the
   * graceful-shutdown lifecycle.
   *
   * @param options - Static module options.
   * @returns The configured dynamic module.
   */
  static override forRoot(options: typeof OPTIONS_TYPE): DynamicModule {
    const snapshot = snapshotOptions(options)
    validateOptions(snapshot)
    const resolved = applyDefaults(snapshot)
    const base = super.forRoot(snapshot)

    return {
      ...base,
      imports: [DiscoveryModule],
      providers: [
        ...(base.providers ?? []),
        { provide: BYMAX_QUEUE_RESOLVED_OPTIONS, useValue: resolved },
        {
          provide: FlowService,
          useFactory: (conn: ConnectionResolver, observers: QueueObserverRegistry): FlowService =>
            new FlowService(
              conn,
              resolved.flows.enabled,
              resolved.prefix,
              resolved.telemetry,
              resolved.enqueueTimeoutMs,
              observers
            ),
          inject: [ConnectionResolver, QueueObserverRegistry]
        },
        {
          provide: MetricsService,
          useFactory: (qs: QueueService): MetricsService =>
            new MetricsService(
              qs,
              resolved.metrics.enabled,
              resolved.metrics.cacheTtlMs,
              resolved.metrics.collectTimeoutMs
            ),
          inject: [QueueService]
        },
        ...BymaxQueueModule.buildCoreProviders({
          provide: BYMAX_QUEUE_OPTIONS,
          useExisting: MODULE_OPTIONS_TOKEN
        })
      ],
      exports: BymaxQueueModule.buildExports()
    }
  }

  /**
   * Asynchronous registration. Use when options depend on other modules
   * (ConfigService, BymaxCacheModule, etc.). Mirrors the NestJS standard async
   * dynamic-module pattern (`useFactory` | `useClass` | `useExisting` + `inject`)
   * and registers the same provider graph and exports as {@link forRoot}, with
   * `global` applied from the `isGlobal` extra. The resolved options and the
   * initialized connection are derived from the async-resolved options at runtime.
   *
   * @param options - Asynchronous module options.
   * @returns The configured dynamic module.
   */
  static forRootAsync(options: typeof ASYNC_OPTIONS_TYPE): DynamicModule {
    const base = super.forRootAsync(readRegistrationOptions(options))

    return {
      ...base,
      imports: [DiscoveryModule, ...(base.imports ?? [])],
      providers: [
        ...(base.providers ?? []),
        {
          provide: BYMAX_QUEUE_RESOLVED_OPTIONS,
          useFactory: (snapshot: BymaxQueueModuleOptions): Readonly<ResolvedQueueOptions> =>
            applyDefaults(snapshot),
          inject: [BYMAX_QUEUE_OPTIONS]
        },
        {
          provide: FlowService,
          useFactory: (
            conn: ConnectionResolver,
            resolved: ResolvedQueueOptions,
            observers: QueueObserverRegistry
          ): FlowService =>
            new FlowService(
              conn,
              resolved.flows.enabled,
              resolved.prefix,
              resolved.telemetry,
              resolved.enqueueTimeoutMs,
              observers
            ),
          inject: [ConnectionResolver, BYMAX_QUEUE_RESOLVED_OPTIONS, QueueObserverRegistry]
        },
        {
          provide: MetricsService,
          useFactory: (qs: QueueService, resolved: ResolvedQueueOptions): MetricsService =>
            new MetricsService(
              qs,
              resolved.metrics.enabled,
              resolved.metrics.cacheTtlMs,
              resolved.metrics.collectTimeoutMs
            ),
          inject: [QueueService, BYMAX_QUEUE_RESOLVED_OPTIONS]
        },
        ...BymaxQueueModule.buildCoreProviders(asyncOptionsProvider())
      ],
      exports: BymaxQueueModule.buildExports()
    }
  }

  /**
   * Providers shared verbatim by both registration paths: the options alias, the
   * initialized connection resolver, the resolved client/mode tokens, and the
   * singleton services. `BYMAX_QUEUE_RESOLVED_OPTIONS`, `FlowService`, and
   * `MetricsService` are intentionally omitted — they differ per path.
   *
   * @param optionsProvider - What `BYMAX_QUEUE_OPTIONS` resolves to: the one snapshot every consumer reads.
   * @returns The shared provider list.
   */
  private static buildCoreProviders(optionsProvider: Provider): Provider[] {
    return [
      optionsProvider,
      {
        provide: ConnectionResolver,
        useFactory: async (opts: BymaxQueueModuleOptions): Promise<ConnectionResolver> => {
          const resolver = new ConnectionResolver(opts)
          await resolver.init()
          return resolver
        },
        inject: [BYMAX_QUEUE_OPTIONS]
      },
      {
        provide: BYMAX_QUEUE_REDIS_CLIENT,
        useFactory: (resolver: ConnectionResolver): Redis => resolver.getClient(),
        inject: [ConnectionResolver]
      },
      {
        provide: BYMAX_QUEUE_CONNECTION_MODE,
        useFactory: (resolver: ConnectionResolver): QueueConnectionMode => resolver.getMode(),
        inject: [ConnectionResolver]
      },
      QueueObserverRegistry,
      QueueService,
      WorkerRegistry,
      QueueEventsRegistry,
      ProcessorDiscoveryService,
      QueueLifecycle,
      QueueCapabilityContributor
    ]
  }

  /**
   * The public exports shared by both registration paths.
   *
   * @returns A fresh exports list (services and injection tokens).
   */
  private static buildExports(): NonNullable<DynamicModule['exports']> {
    return [
      QueueService,
      FlowService,
      MetricsService,
      ConnectionResolver,
      QueueObserverRegistry,
      WorkerRegistry,
      QueueEventsRegistry,
      BYMAX_QUEUE_OPTIONS,
      BYMAX_QUEUE_RESOLVED_OPTIONS,
      BYMAX_QUEUE_REDIS_CLIENT,
      BYMAX_QUEUE_CONNECTION_MODE
    ]
  }
}
