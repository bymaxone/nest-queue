/**
 * @fileoverview Tells `@bymax-one/nest-core` what this package has switched on, without importing it.
 * @layer server/capabilities
 */

import { Inject, Injectable, SetMetadata } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { BYMAX_QUEUE_RESOLVED_OPTIONS } from '../bymax-queue.constants'
import type { ResolvedQueueOptions } from '../config/resolved-options'
import { BYMAX_QUEUE_CAPABILITIES } from './capability-names'
import type { BymaxQueueCapabilityName } from './capability-names'
import { ADMIN_MODULE_MARKER, OBSERVABILITY_MODULE_MARKER } from './capability-markers'
import { CAPABILITY_CONTRACT_VERSION, CAPABILITY_CONTRIBUTOR_METADATA } from './capability-contract'
import type { CapabilityContribution, CapabilityEntry } from './capability-contract'

/** The version of this package, written into the bundle by the build. */
declare const __BYMAX_QUEUE_VERSION__: string

/** The package name the contribution carries. */
const PACKAGE_NAME = '@bymax-one/nest-queue'

/**
 * The one capability contributor of this package: every name of {@link BYMAX_QUEUE_CAPABILITIES} is
 * always listed, enabled or not, and none is public. It carries names and flags only, never an
 * option value, a queue name, a connection detail or a path.
 */
@Injectable()
@SetMetadata(CAPABILITY_CONTRIBUTOR_METADATA, BYMAX_QUEUE_CAPABILITIES)
export class QueueCapabilityContributor {
  /**
   * @param resolved - The resolved module options, which say what is switched on.
   * @param moduleRef - Used to find whether an optional module is imported.
   */
  constructor(
    @Inject(BYMAX_QUEUE_RESOLVED_OPTIONS) private readonly resolved: Readonly<ResolvedQueueOptions>,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef
  ) {}

  /**
   * What this package reports. Synchronous, and never throws: a name that cannot be read is
   * reported as disabled.
   *
   * @returns The contribution, one entry per name, in the order of the list.
   */
  contributeCapabilities(): CapabilityContribution {
    return {
      contractVersion: CAPABILITY_CONTRACT_VERSION,
      package: PACKAGE_NAME,
      version: __BYMAX_QUEUE_VERSION__,
      capabilities: BYMAX_QUEUE_CAPABILITIES.map((name): CapabilityEntry => ({
        name,
        isEnabled: this.isEnabled(name)
      }))
    }
  }

  /** Whether one name is switched on. */
  private isEnabled(name: BymaxQueueCapabilityName): boolean {
    switch (name) {
      case 'queue':
        return true
      case 'queue.flows':
        return this.resolved.flows.enabled
      case 'queue.metrics':
        return this.resolved.metrics.enabled
      case 'queue.telemetry':
        return this.resolved.telemetry !== undefined
      case 'queue.admin':
        return this.isImported(ADMIN_MODULE_MARKER)
      case 'queue.observability':
        return this.isImported(OBSERVABILITY_MODULE_MARKER)
    }
  }

  /** Whether the provider of a marker exists anywhere in the application; a failed lookup is no. */
  private isImported(marker: symbol): boolean {
    try {
      return this.moduleRef.get(marker, { strict: false }) === true
    } catch {
      return false
    }
  }
}
