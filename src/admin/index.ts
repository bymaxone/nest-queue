/**
 * @fileoverview Public surface of `@bymax-one/nest-queue/admin`: read-only inspection of declared
 * queues. It ships no controller, guard or route, and never returns a job's payload.
 * @layer admin
 */

export { BymaxQueueAdminModule } from './bymax-queue-admin.module'
export { BYMAX_QUEUE_ADMIN_OPTIONS } from './bymax-queue-admin.constants'
export { QueueActionsService } from './services/queue-actions.service'
export { QueueInspectionService } from './services/queue-inspection.service'
export type {
  BymaxQueueAdminModuleAsyncOptions,
  BymaxQueueAdminModuleOptions,
  QueueAdminDeclaration
} from './interfaces/admin-module-options.interface'
export type {
  JobDetail,
  JobPayloadDescription,
  JobSummary,
  ListJobsParams,
  ListSchedulersParams,
  BulkActionResult,
  DiscardFailedParams,
  IQueueAdminAuditSink,
  QueueActionContext,
  QueueAdminActor,
  QueueAdminAuditAction,
  QueueAdminAuditEvent,
  QueueAdminConfig,
  QueueAdminDefaultJobPolicy,
  QueueAdminJobState,
  QueueAdminLocalWorker,
  QueueAdminOrder,
  QueueAdminPage,
  QueueOverview,
  QueuePauseResult,
  RemoveJobResult,
  RetentionPolicy,
  RequeueFailedParams,
  RetryJobResult,
  SchedulerSummary
} from './types/admin.types'
