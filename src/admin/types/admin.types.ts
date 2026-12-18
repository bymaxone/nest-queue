/**
 * @fileoverview The shapes the inspection service returns. None of them carries a job's payload,
 * its options, its return value or its logs: a job's content is described, never passed on.
 * @layer admin/types
 */

/** The state a job is in, as the inspection service names it. */
export type QueueAdminJobState =
  | 'waiting'
  | 'active'
  | 'delayed'
  | 'prioritized'
  | 'waiting-children'
  | 'completed'
  | 'failed'
  | 'paused'

/** How long finished jobs are kept: never removed, removed at once, or kept up to a count and/or an age. */
export type RetentionPolicy =
  | { readonly kind: 'keep-all' }
  | { readonly kind: 'remove' }
  | {
      readonly kind: 'bounded'
      readonly maxCount: number | null
      readonly maxAgeSeconds: number | null
    }

/** A worker this process runs for a queue. Workers of other processes are never listed. */
export interface QueueAdminLocalWorker {
  /** How many jobs the worker runs at once. */
  readonly concurrency: number
  /** Whether the worker is currently consuming jobs. */
  readonly isRunning: boolean
}

/** The retry and retention policy a job gets when it is enqueued with no per-job override. */
export interface QueueAdminDefaultJobPolicy {
  /** Most attempts of one job, the first included. */
  readonly attempts: number
  /** The retry delay, or `null` when a failed attempt is retried at once. */
  readonly backoff: {
    readonly type: string
    readonly delayMs: number
    readonly jitter: number | null
  } | null
  /** How long completed jobs are kept. */
  readonly removeOnComplete: RetentionPolicy
  /** How long failed jobs are kept. The failed list is only as long as this says. */
  readonly removeOnFail: RetentionPolicy
}

/** One declared queue as an operator sees it. */
export interface QueueOverview {
  /** The queue name, exactly as declared. */
  readonly name: string
  /** The operator-facing name the declaration gave. */
  readonly label: string
  /** Whether the host declared the queue open to actions. */
  readonly isActionable: boolean
  /** The job count of every state; `null` when the read failed (see `status`). */
  readonly counts: Readonly<Record<QueueAdminJobState, number>> | null
  /** Whether the queue is paused; `null` when the read failed (see `status`). */
  readonly isPaused: boolean | null
  /** `ok`, or `unavailable` when `counts` and `isPaused` could not be read. */
  readonly status: 'ok' | 'unavailable'
  /** Workers registered in THIS process for the queue; empty when there are none. */
  readonly localWorkers: readonly QueueAdminLocalWorker[]
  /**
   * The policy applied to a job enqueued with no per-job override, as the `Queue` this process
   * holds carries it, so a per-queue override is included. `null` when this process holds no
   * `Queue` for the name and in an `unavailable` overview: the policy is only known for a queue
   * this process has opened, and it is never guessed from the module defaults.
   */
  readonly defaultJobPolicy: QueueAdminDefaultJobPolicy | null
  /** ISO 8601, by the reading host's clock. */
  readonly collectedAt: string
}

/** One job in a list. Everything here is metadata of the job, never its content. */
export interface JobSummary {
  /** The job id. */
  readonly id: string
  /** The job name. */
  readonly name: string
  /** The state the job was listed in, or `unknown` when BullMQ could not say. */
  readonly state: QueueAdminJobState | 'unknown'
  /** Attempts that have run. */
  readonly attemptsMade: number
  /** Most attempts the job may run. */
  readonly attemptsMax: number
  /** ISO 8601. */
  readonly createdAt: string
  /** ISO 8601 of the start of the latest attempt, or `null`. */
  readonly processedAt: string | null
  /** ISO 8601 of the end of the job, or `null` while it has not finished. */
  readonly finishedAt: string | null
  /** Cut to `maxFieldLength`, control characters replaced; `null` when the job has not failed. */
  readonly failedReason: string | null
  /** Whether `failedReason` was cut. */
  readonly isFailedReasonTruncated: boolean
  /** The priority, or `null` when the job has none. */
  readonly priority: number | null
  /** The id of the scheduler that produced the job, or `null`. */
  readonly schedulerId: string | null
  /** ISO 8601 of when a delayed job is due; absent for a job that is not delayed. */
  readonly delayUntil?: string
}

/** A description of a job's payload: its size and the names of its top-level keys, never a value. */
export interface JobPayloadDescription {
  /** UTF-8 bytes of the payload as BullMQ stores it (its JSON text). */
  readonly sizeBytes: number
  /** Top-level key names, in stored order, at most `maxPayloadKeys`, each cut to 64 characters. */
  readonly keyNames: readonly string[]
  /** Whether the list of names was cut. */
  readonly isKeyListTruncated: boolean
}

/** One job in full. The payload is described, never returned. */
export interface JobDetail extends JobSummary {
  /** Newest attempt first; at most `maxStackTraces`, each at most `maxStackFrames` lines. */
  readonly stackTraces: readonly (readonly string[])[]
  /** Whether a stack trace or a line of one was cut, or a trace was left out. */
  readonly isStackTruncated: boolean
  /** The progress when it is a number, otherwise `null`. */
  readonly progress: number | null
  /** The parent job of a flow, or `null`. */
  readonly parent: { readonly queueName: string; readonly id: string } | null
  /** The retry delay the job was enqueued with, or `null`. */
  readonly backoff: { readonly delayMs: number } | null
  /** `null` when the job's data is not a plain object or could not be measured. */
  readonly payload: JobPayloadDescription | null
}

/** One Job Scheduler. The template's data and options are never included. */
export interface SchedulerSummary {
  /** The scheduler id. */
  readonly id: string
  /** The name of the jobs it produces. */
  readonly jobName: string
  /** The cron pattern, or `null` for an interval scheduler. */
  readonly pattern: string | null
  /** The interval in milliseconds, or `null` for a cron scheduler. */
  readonly everyMs: number | null
  /** The time zone of the pattern, or `null`. */
  readonly tz: string | null
  /** ISO 8601, or `null` when no run is scheduled. */
  readonly nextRunAt: string | null
  /** ISO 8601 of the newest finished job among those the read looked at, or `null`. */
  readonly lastRunAt: string | null
  /** How that job ended, or `null` when `lastRunAt` is. */
  readonly lastRunState: 'completed' | 'failed' | null
  /** How many runs the scheduler has made, or `null`. */
  readonly iterationCount: number | null
  /** The most runs it may make, or `null`. */
  readonly limit: number | null
  /** ISO 8601 of its end date, or `null`. */
  readonly endsAt: string | null
}

/** One page of a list. */
export interface QueueAdminPage<T> {
  /** The entries of the page. */
  readonly items: readonly T[]
  /** The cursor of the next page, or `null` at the end. Opaque; valid for the same queue and list only. */
  readonly nextCursor: string | null
}

/** The order of a job list. */
export type QueueAdminOrder = 'newest' | 'oldest'

/** What `listJobs` accepts. */
export interface ListJobsParams {
  /** The state to list. */
  readonly state: QueueAdminJobState
  /** Page size: 1 to `maxPageSize`; `defaultPageSize` when omitted. */
  readonly limit?: number
  /** The `nextCursor` of the previous page of this queue and state. */
  readonly cursor?: string
  /** `newest` (default) lists BullMQ's descending order of the state; `oldest` the reverse. */
  readonly order?: QueueAdminOrder
}

/** What `listSchedulers` accepts. */
export interface ListSchedulersParams {
  /** Page size: 1 to `maxPageSize`; `defaultPageSize` when omitted. */
  readonly limit?: number
  /** The `nextCursor` of the previous page of this queue. */
  readonly cursor?: string
}

/** The settings of the inspection surface, with no connection detail. */
export interface QueueAdminConfig {
  /** The Redis key prefix of the queues. */
  readonly prefix: string
  /** How the library holds its connection. */
  readonly connectionMode: 'mode-a-byo' | 'mode-b-owned'
  /** Whether flows are enabled on the module. */
  readonly isFlowsEnabled: boolean
  /** Whether metrics are enabled on the module. */
  readonly isMetricsEnabled: boolean
  /** The ceiling of `limit`. */
  readonly maxPageSize: number
  /** The page size when `limit` is omitted. */
  readonly defaultPageSize: number
  /** The deepest a cursor may reach into a list. */
  readonly maxOffset: number
  /** Most characters of `failedReason`, of one stack line and of a job or scheduler job name. */
  readonly maxFieldLength: number
  /** Most lines of one stack trace. */
  readonly maxStackFrames: number
  /** Most stack traces of one job. */
  readonly maxStackTraces: number
  /** The deadline of one admin call. */
  readonly timeoutMs: number
  /** Whether the host bound an audit sink; without one every action is refused. */
  readonly isAuditConfigured: boolean
  /** Most payload key names `getJob` reports. */
  readonly maxPayloadKeys: number
  /** The declared queues, in declaration order. */
  readonly queues: readonly {
    readonly name: string
    readonly label: string
    readonly isActionable: boolean
  }[]
}

/** Who performs an action, as the host's own resolver identified them. */
export interface QueueAdminActor {
  /** The actor's identifier. Not empty. */
  readonly id: string
  /** The tenant the actor acts for, when the host is multi-tenant. */
  readonly tenantId?: string
}

/** The trailing argument of every action: who is acting. The library never derives it from a request. */
export interface QueueActionContext {
  /** The actor of the action. */
  readonly actor: QueueAdminActor
}

/** The action an audit event is about. */
export type QueueAdminAuditAction =
  'pause' | 'resume' | 'retry_job' | 'remove_job' | 'requeue_failed' | 'discard_failed'

/**
 * One record of an action's outcome, handed to the host's {@link IQueueAdminAuditSink} once the
 * action has ended, refused or not. It names no job data, failed reason or stack, and the actor is
 * the one the host passed.
 */
export interface QueueAdminAuditEvent {
  /** The action. */
  readonly action: QueueAdminAuditAction
  /** The queue name as called, or `null` when it was not a bounded, well-formed string. */
  readonly queueName: string | null
  /** The job the action named, or `null` for a queue-wide action or an unusable id. */
  readonly jobId: string | null
  /** Who acted: the `id` and the `tenantId` of the call's actor, and nothing else of it. */
  readonly actor: QueueAdminActor
  /** ISO 8601 instant the outcome was recorded. */
  readonly at: string
  /** Whether the action ran to its answer (`completed`) or ended in an error (`failed`). */
  readonly phase: 'completed' | 'failed'
  /**
   * The jobs the action changed, or that a dry run would change; `null` for pause, resume and a
   * failed action.
   */
  readonly affectedCount: number | null
  /** Whether the call asked for a dry run. */
  readonly isDryRun: boolean
  /** The library error code a `failed` action ended with, or `null`. */
  readonly errorCode: string | null
}

/**
 * Where the host persists the record of every administration action. A throw, a rejection or no
 * answer loses that record, logs it, and never changes the action's result. The wait for the
 * answer is what is left of the call's deadline when the action ends, and never less than 100 ms.
 */
export interface IQueueAdminAuditSink {
  /**
   * Record one event.
   *
   * @param event - A frozen object of its own, not reused.
   */
  record(event: QueueAdminAuditEvent): void | Promise<void>
}

/** What `pauseQueue` and `resumeQueue` report: the state the queue is in now. */
export interface QueuePauseResult {
  /** The queue name, exactly as declared. */
  readonly name: string
  /** Whether the queue is paused after the call. */
  readonly isPaused: boolean
}

/** What `retryJob` reports. */
export interface RetryJobResult {
  /** The job id. */
  readonly id: string
  /** The state the job is in after the call. */
  readonly state: 'waiting'
}

/** What `removeJob` reports. */
export interface RemoveJobResult {
  /** The job id. */
  readonly id: string
  /** `removed`, or `missing` when there was no such job: removing a job twice is not an error. */
  readonly status: 'removed' | 'missing'
}

/** The parameters of `requeueFailed`. */
export interface RequeueFailedParams {
  /** The most jobs to move, a whole number from 1 to `maxBulkSize`. Default `maxBulkSize`. */
  readonly limit?: number
  /**
   * Only jobs that failed at or before this instant: an ISO 8601 date (UTC midnight), or a date and
   * time with `Z` or a `±hh:mm` offset. Anything else is `INVALID_QUERY`. Default: all.
   */
  readonly olderThan?: string
  /** Count what would move and move nothing. Default `false`. */
  readonly isDryRun?: boolean
}

/** The parameters of `discardFailed`. */
export interface DiscardFailedParams {
  /** The most jobs to remove, a whole number from 1 to `maxBulkSize`. Default `maxBulkSize`. */
  readonly limit?: number
  /** Only jobs that failed at least this many milliseconds ago, a non-negative whole number. */
  readonly olderThanMs?: number
  /** Count what would be removed and remove nothing. Default `false`. */
  readonly isDryRun?: boolean
}

/** What `requeueFailed` and `discardFailed` report. */
export interface BulkActionResult {
  /** The queue name, exactly as declared. */
  readonly name: string
  /** Jobs written, or that a real run would write when `isDryRun` is true. */
  readonly affectedCount: number
  /** Failed jobs left after the call, or that would be left. */
  readonly remainingCount: number
  /** `false` when matching jobs were left by the limit or by the deadline: call again. */
  readonly isComplete: boolean
  /**
   * `false` when the deadline ended while a later write was still in flight: that write may have
   * applied, so `affectedCount` counts only writes known to have finished (a lower bound) and
   * `remainingCount` is an upper bound. The unknown part is one job for a requeue and at most one
   * chunk of 500 for a discard. Re-read the failed set before you decide what to do next.
   */
  readonly isOutcomeKnown: boolean
  /** Whether nothing was written. */
  readonly isDryRun: boolean
}
