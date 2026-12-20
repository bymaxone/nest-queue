/**
 * @fileoverview The closed list of capability names this package contributes.
 * @layer server/capabilities
 */

/**
 * The capabilities `@bymax-one/nest-queue` reports about itself, each enabled or not. The first
 * segment, `queue`, belongs to this package. Every entry is hidden from the public capability
 * document: each says how a deployment is wired, never what a browser needs in order to render.
 *
 * | Name                  | Meaning                                    | Enabled when                                       |
 * | --------------------- | ------------------------------------------ | -------------------------------------------------- |
 * | `queue`               | The queue module is registered             | always                                             |
 * | `queue.flows`         | Parent/child job flows                     | the `flows.enabled` option is on                   |
 * | `queue.metrics`       | Queue depth counts read from Redis         | the `metrics.enabled` option is on                 |
 * | `queue.telemetry`     | A telemetry instance on every queue/worker | the `telemetry` option is set                      |
 * | `queue.admin`         | Queue inspection and operator actions      | `BymaxQueueAdminModule` is imported                |
 * | `queue.observability` | Metrics, health and tracing integrations   | `BymaxQueueObservabilityModule` is imported        |
 *
 * @example
 * import { BYMAX_QUEUE_CAPABILITIES } from '@bymax-one/nest-queue'
 * BYMAX_QUEUE_CAPABILITIES.includes('queue.flows') // true
 */
export const BYMAX_QUEUE_CAPABILITIES = Object.freeze([
  'queue',
  'queue.flows',
  'queue.metrics',
  'queue.telemetry',
  'queue.admin',
  'queue.observability'
] as const)

/** One name of {@link BYMAX_QUEUE_CAPABILITIES}. */
export type BymaxQueueCapabilityName = (typeof BYMAX_QUEUE_CAPABILITIES)[number]
