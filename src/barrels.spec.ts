/**
 * @fileoverview Pins the runtime names each barrel exports. A barrel is where the published surface
 * is decided, so a name that appears or disappears must be a change someone wrote down here.
 *
 * @layer tests
 */
import * as admin from './admin'
import * as observability from './observability'
import * as server from './server'
import * as constants from './server/constants'
import * as shared from './shared'

/** Reads every export, so a re-export that stopped resolving shows up as a missing value. */
function exportedNames(barrel: object): string[] {
  return Object.entries(barrel)
    .filter(([, value]) => value !== undefined)
    .map(([name]) => name)
    .sort()
}

describe('barrels', () => {
  /** The server entry is the package's main surface; the list is the whole of its runtime half. */
  it('exports exactly these runtime names from the server entry', () => {
    expect(exportedNames(server)).toEqual([
      'BYMAX_QUEUE_CAPABILITIES',
      'BYMAX_QUEUE_CONNECTION_MODE',
      'BYMAX_QUEUE_OPTIONS',
      'BYMAX_QUEUE_REDIS_CLIENT',
      'BYMAX_QUEUE_RESOLVED_OPTIONS',
      'BymaxQueueModule',
      'ConnectionResolver',
      'DEFAULT_JOB_OPTIONS',
      'DEFAULT_METRICS_CACHE_TTL_MS',
      'DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS',
      'DEFAULT_WORKER_CONCURRENCY',
      'FlowService',
      'JOB_STATUS',
      'MAX_WORKER_CONCURRENCY',
      'MetricsService',
      'OnQueueEvent',
      'OnWorkerEvent',
      'Process',
      'Processor',
      'QUEUE_ERROR_CODES',
      'QUEUE_ERROR_MESSAGES',
      'QueueEventsRegistry',
      'QueueException',
      'QueueObserverRegistry',
      'QueueService',
      'WorkerRegistry'
    ])
  })

  /** The administration entry: no surface may appear here unannounced. */
  it('exports exactly these runtime names from the admin entry', () => {
    expect(exportedNames(admin)).toEqual([
      'BYMAX_QUEUE_ADMIN_OPTIONS',
      'BymaxQueueAdminModule',
      'QueueActionsService',
      'QueueInspectionService'
    ])
  })

  /** The shared entry carries constants only, so a service reaching it would be a leak. */
  it('exports exactly these runtime names from the shared entry', () => {
    expect(exportedNames(shared)).toEqual(['JOB_STATUS', 'QUEUE_ERROR_CODES'])
  })

  /** The optional entry: its names pull in the optional peers, so none may move to the main one. */
  it('exports exactly these runtime names from the observability entry', () => {
    expect(exportedNames(observability)).toEqual([
      'BymaxQueueObservabilityModule',
      'QUEUE_HEALTH_INDICATOR_NAME',
      'QueueHealthIndicator',
      'QueueMetricsContributor',
      'QueueTracingObserver'
    ])
  })

  /** The internal constants barrel, including the one default the server entry does not publish. */
  it('exports exactly these runtime names from the constants barrel', () => {
    expect(exportedNames(constants)).toEqual([
      'DEFAULT_CONNECTION_READY_TIMEOUT_MS',
      'DEFAULT_JOB_OPTIONS',
      'DEFAULT_METRICS_CACHE_TTL_MS',
      'DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS',
      'DEFAULT_WORKER_CONCURRENCY',
      'QUEUE_ERROR_CODES',
      'QUEUE_ERROR_MESSAGES'
    ])
  })
})
