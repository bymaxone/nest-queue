/**
 * @fileoverview Public entry point for the server subpath — the NestJS module,
 * services, tokens, errors, and convenience type re-exports.
 * @layer barrel
 */

// Root module
export { BymaxQueueModule } from './bymax-queue.module'

// Injection tokens
export {
  BYMAX_QUEUE_OPTIONS,
  BYMAX_QUEUE_REDIS_CLIENT,
  BYMAX_QUEUE_CONNECTION_MODE,
  BYMAX_QUEUE_RESOLVED_OPTIONS
} from './bymax-queue.constants'

// Public services
export { BYMAX_QUEUE_CAPABILITIES } from './capabilities/capability-names'
export type { BymaxQueueCapabilityName } from './capabilities/capability-names'
export { QueueService } from './services/queue.service'
export { FlowService } from './services/flow.service'
export { MetricsService } from './services/metrics.service'
export { ConnectionResolver } from './services/connection-resolver.service'
export { WorkerRegistry } from './services/worker-registry.service'
export type {
  ProgrammaticWorkerConfig,
  SandboxedWorkerConfig
} from './services/worker-registry.service'
export { QueueEventsRegistry } from './services/queue-events-registry.service'
export { QueueObserverRegistry } from './observability/queue-observer'
export type {
  JobFinishedEvent,
  JobOutcome,
  QueueObserveInfo,
  QueueObserver,
  TraceCarrier
} from './observability/queue-observer'

// Advanced (type-only): the graceful-shutdown orchestrator is registered and run
// automatically by BymaxQueueModule. It is surfaced as a type for advanced
// consumers that need to reference it; it is not meant to be constructed directly.
export type { QueueLifecycle } from './lifecycle/queue-lifecycle.service'

// Processor decorators
export { Processor } from './decorators/processor.decorator'
export { Process } from './decorators/process.decorator'
export { OnWorkerEvent } from './decorators/on-worker-event.decorator'
export type { WorkerEventName } from './decorators/on-worker-event.decorator'
export { OnQueueEvent } from './decorators/on-queue-event.decorator'
export type { QueueEventName } from './decorators/on-queue-event.decorator'

// Public interface types
export type {
  BymaxQueueModuleOptions,
  BymaxQueueModuleAsyncOptions,
  BymaxQueueOptionsFactory
} from './interfaces/queue-module-options.interface'
export type {
  QueueConnectionConfig,
  QueueConnectionMode
} from './interfaces/queue-connection.interface'
export type { WorkerOptions } from './interfaces/worker-options.interface'
export type {
  ProcessorMetadata,
  ProcessHandlerMetadata,
  QueueEventListenerMetadata
} from './interfaces/processor-metadata.interface'
export type { BulkJob } from './interfaces/queue-job-data.interface'

// Errors and constants
export { QueueException } from './errors/queue-exception'
export { QUEUE_ERROR_CODES, QUEUE_ERROR_MESSAGES } from './constants/error-codes'
export type { QueueErrorCode } from './constants/error-codes'
export {
  DEFAULT_WORKER_CONCURRENCY,
  MAX_WORKER_CONCURRENCY,
  DEFAULT_JOB_OPTIONS,
  DEFAULT_METRICS_CACHE_TTL_MS,
  DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS
} from './constants/default-options'

// BullMQ convenience type re-exports
export type {
  Job,
  JobsOptions,
  Queue,
  Worker,
  QueueEvents,
  FlowProducer,
  FlowJob,
  JobNode,
  JobSchedulerJson,
  Telemetry,
  SandboxedJob
} from 'bullmq'

// Shared re-exports
export type { JobStatus } from '../shared/types/job-status.types'
export type { QueueMetrics } from '../shared/types/queue-metrics.types'
export type { JobSchedulerRepeatOptions } from '../shared/types/job-scheduler-options.types'
export { JOB_STATUS } from '../shared/constants/job-status'
