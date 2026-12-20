/**
 * @fileoverview The administration module: wires the read-only `QueueInspectionService` over the
 * queues the host declared. It needs `BymaxQueueModule` to be registered, and ships no controller,
 * guard or route: how the service is exposed, and to whom, is the host's decision.
 * @layer admin
 */

import { Module } from '@nestjs/common'
import type { DynamicModule, Provider } from '@nestjs/common'

import { BYMAX_QUEUE_ADMIN_OPTIONS } from './bymax-queue-admin.constants'
import { readGlobalFlag, resolveAdminOptions } from './config/resolve-admin-options'
import type {
  BymaxQueueAdminModuleAsyncOptions,
  BymaxQueueAdminModuleOptions
} from './interfaces/admin-module-options.interface'
import { QueueActionsService } from './services/queue-actions.service'
import { QueueInspectionService } from './services/queue-inspection.service'
import { ADMIN_MODULE_MARKER } from '../server/capabilities/capability-markers'

/** The pieces both registrations share. */
function assemble(
  options: Provider,
  isGlobal: boolean,
  imports: DynamicModule['imports']
): DynamicModule {
  return {
    module: BymaxQueueAdminModule,
    global: isGlobal,
    imports: imports ?? [],
    providers: [
      options,
      { provide: ADMIN_MODULE_MARKER, useValue: true },
      QueueInspectionService,
      QueueActionsService
    ],
    exports: [QueueInspectionService, QueueActionsService]
  }
}

/**
 * Read-only inspection of the declared queues.
 *
 * @example
 * BymaxQueueAdminModule.forRoot({ queues: [{ name: 'email', label: 'E-mail' }] })
 */
@Module({})
export class BymaxQueueAdminModule {
  /**
   * Register the module with static options.
   *
   * @param options - The declared queues and the bounds.
   * @returns The dynamic module.
   * @throws {QueueException} `INVALID_OPTIONS` (500) when the options are malformed.
   */
  static forRoot(options: BymaxQueueAdminModuleOptions): DynamicModule {
    const resolved = resolveAdminOptions(options)
    return assemble(
      { provide: BYMAX_QUEUE_ADMIN_OPTIONS, useValue: resolved },
      resolved.isGlobal,
      []
    )
  }

  /**
   * Register the module with options built by a factory. The factory's options are validated when
   * the module is built, so a malformed declaration still fails the boot.
   *
   * @param options - The factory, what it injects and whether the module is global.
   * @returns The dynamic module.
   * @throws {QueueException} `INVALID_OPTIONS` (500) when `isGlobal` is given and is not a boolean.
   */
  static forRootAsync(options: BymaxQueueAdminModuleAsyncOptions): DynamicModule {
    const provider: Provider = {
      provide: BYMAX_QUEUE_ADMIN_OPTIONS,
      useFactory: async (...args: never[]) =>
        resolveAdminOptions(await options.useFactory(...args)),
      inject: options.inject ?? []
    }
    return assemble(provider, readGlobalFlag(options.isGlobal), options.imports)
  }
}
