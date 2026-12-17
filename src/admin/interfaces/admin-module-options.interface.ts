/**
 * @fileoverview The options of the administration module.
 * @layer admin/interfaces
 */

import type { DynamicModule, InjectionToken, OptionalFactoryDependency } from '@nestjs/common'

import type { IQueueAdminAuditSink } from '../types/admin.types'

/** One queue the inspection surface may read. */
export interface QueueAdminDeclaration {
  /** The queue name, exactly as passed to `enqueue` or `@Processor`. */
  readonly name: string
  /** The name shown on an operator-facing surface. Not empty. */
  readonly label: string
  /**
   * Allow the actions of `QueueActionsService` on this queue. Default `false`: a queue is read-only
   * until the host says otherwise, and an action on any other queue is refused.
   */
  readonly isActionable?: boolean
}

/** A declaration after validation: `isActionable` is always present. */
export interface ResolvedAdminDeclaration extends QueueAdminDeclaration {
  /** See {@link QueueAdminDeclaration.isActionable}; `false` when the host gave none. */
  readonly isActionable: boolean
}

/** The options of `BymaxQueueAdminModule`. */
export interface BymaxQueueAdminModuleOptions {
  /**
   * The queues this surface may read. Not empty, names unique. Validated and frozen at wiring: the
   * library never discovers a queue from Redis or from what the process has opened.
   */
  readonly queues: readonly QueueAdminDeclaration[]
  /** Most top-level key names of a payload `getJob` reports, 0 to 200; `0` reports none. Default 50. */
  readonly maxPayloadKeys?: number
  /** Hard ceiling of `limit`, 1 to 1000; a larger request is refused, not clamped. Default 100. */
  readonly maxPageSize?: number
  /** Page size when `limit` is omitted, 1 to `maxPageSize`. Default 25. */
  readonly defaultPageSize?: number
  /**
   * Hard ceiling of `limit` on `requeueFailed` and `discardFailed`, 1 to 10 000; a larger request is
   * refused, not clamped. Default 1000.
   */
  readonly maxBulkSize?: number
  /** Most characters of `failedReason`, 1 to 100 000. Default 2000. */
  readonly maxFieldLength?: number
  /** Most lines of one stack trace, 1 to 1000. Default 50. */
  readonly maxStackFrames?: number
  /** Most attempts' stack traces returned, newest first, 0 to 20. Default 3. */
  readonly maxStackTraces?: number
  /** The deadline of one admin call in milliseconds. Default: the module's `enqueueTimeoutMs`. */
  readonly timeoutMs?: number
  /**
   * Where the host persists the record of every action. Without it every action is refused with
   * `queue.admin_actions_disabled`: an action nobody can trace does not run. Called once per action,
   * after its outcome and refusals included, under the call's deadline.
   */
  readonly audit?: IQueueAdminAuditSink
  /** Register the module globally. Default `false`. */
  readonly isGlobal?: boolean
}

/** Async wiring for `BymaxQueueAdminModule.forRootAsync`. */
export interface BymaxQueueAdminModuleAsyncOptions {
  /** Modules exporting whatever the factory injects. */
  readonly imports?: DynamicModule['imports']
  /** Providers injected into the factory. */
  readonly inject?: (InjectionToken | OptionalFactoryDependency)[]
  /** Builds the administration options. */
  readonly useFactory: (
    ...args: never[]
  ) => BymaxQueueAdminModuleOptions | Promise<BymaxQueueAdminModuleOptions>
  /** Register globally; decided before the factory runs, because Nest needs it to build the module. Default `false`. */
  readonly isGlobal?: boolean
}

/** The options after validation: every bound filled, and `timeoutMs` left to the module's own. */
export interface ResolvedAdminOptions {
  /** The declared queues, frozen, each with its `isActionable` filled in. */
  readonly queues: readonly ResolvedAdminDeclaration[]
  /** See {@link BymaxQueueAdminModuleOptions.maxPayloadKeys}. */
  readonly maxPayloadKeys: number
  /** See {@link BymaxQueueAdminModuleOptions.maxPageSize}. */
  readonly maxPageSize: number
  /** See {@link BymaxQueueAdminModuleOptions.defaultPageSize}. */
  readonly defaultPageSize: number
  /** See {@link BymaxQueueAdminModuleOptions.maxBulkSize}. */
  readonly maxBulkSize: number
  /** See {@link BymaxQueueAdminModuleOptions.maxFieldLength}. */
  readonly maxFieldLength: number
  /** See {@link BymaxQueueAdminModuleOptions.maxStackFrames}. */
  readonly maxStackFrames: number
  /** See {@link BymaxQueueAdminModuleOptions.maxStackTraces}. */
  readonly maxStackTraces: number
  /** The deadline when the options gave one; the module's `enqueueTimeoutMs` applies otherwise. */
  readonly timeoutMs: number | undefined
  /** See {@link BymaxQueueAdminModuleOptions.audit}. */
  readonly audit: IQueueAdminAuditSink | undefined
  /** Whether the module is global. */
  readonly isGlobal: boolean
}
