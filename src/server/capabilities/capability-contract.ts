/**
 * @fileoverview The capability contract of `@bymax-one/nest-core`, declared locally so this package
 * contributes to it without importing the core. A spec compares each declaration with the real one.
 * @layer server/capabilities
 */

/** The revision of the contract a contribution is written against. */
export const CAPABILITY_CONTRACT_VERSION = 1

/** The Reflect metadata key the core reads to find a contributor and the names it may use. */
export const CAPABILITY_CONTRIBUTOR_METADATA = 'bymax-one:capability-contributor'

/** One feature, on or off. */
export interface CapabilityEntry {
  /** A constant dotted name; never built from configuration or any other runtime value. */
  readonly name: string
  /** Whether this deployment has the feature switched on. */
  readonly isEnabled: boolean
  /** Whether the public document may carry this entry. Omitted here: every entry is hidden. */
  readonly isPublic?: boolean
}

/** What one contributor says about itself. */
export interface CapabilityContribution {
  /** The revision of the contract the contribution is written against. */
  readonly contractVersion: typeof CAPABILITY_CONTRACT_VERSION
  /** The npm package describing itself. */
  readonly package: string
  /** That package's own version. */
  readonly version: string
  /** The entries, in a fixed order. */
  readonly capabilities: readonly CapabilityEntry[]
}
