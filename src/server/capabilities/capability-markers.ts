/**
 * @fileoverview The marker tokens an optional module provides so the capability contributor can
 * tell it is imported. `Symbol.for` makes the value one across the bundles, which each hold their
 * own copy of this file.
 * @layer server/capabilities
 */

/** Provided by `BymaxQueueAdminModule`. */
export const ADMIN_MODULE_MARKER = Symbol.for('bymax-one:queue:admin')

/** Provided by `BymaxQueueObservabilityModule`. */
export const OBSERVABILITY_MODULE_MARKER = Symbol.for('bymax-one:queue:observability')
