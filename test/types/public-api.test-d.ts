/**
 * @fileoverview Compile-time type tests for the public API of `@bymax-one/nest-queue`.
 * @layer test
 *
 * The published signatures are part of the product: a consumer typing a job
 * payload, narrowing a `JobStatus`, or switching on a `QueueErrorCode` depends on
 * these shapes being exactly what the documentation promises. These assertions
 * lock the generic flow through the producer API, the discriminated union behind
 * the Job Schedulers surface, and the identity of the constants re-exported from
 * both subpaths — so a refactor that silently widens or loosens a signature fails
 * `pnpm test:types` (`tsc`). There is no runtime here; everything is checked by
 * the compiler.
 */
import type { DynamicModule } from '@nestjs/common'
import type { Job } from 'bullmq'
import type { handBackOf, HandBack } from '../../src/shared/hand-back'
import type { CapabilityContribution as CoreContribution } from '@bymax-one/nest-core/capabilities'
import type { CapabilityContribution as LocalContribution } from '../../src/server/capabilities/capability-contract'

// Everything is imported with `import type`: the assertions only ever appear in
// type position (`typeof X`), so nothing here emits a runtime import.
import type {
  BymaxQueueCapabilityName,
  BymaxQueueModule,
  BymaxQueueModuleAsyncOptions,
  BymaxQueueModuleOptions,
  BulkJob,
  BYMAX_QUEUE_CAPABILITIES,
  BYMAX_QUEUE_OPTIONS,
  BYMAX_QUEUE_REDIS_CLIENT,
  BYMAX_QUEUE_CONNECTION_MODE,
  BYMAX_QUEUE_RESOLVED_OPTIONS,
  ConnectionResolver,
  FlowService,
  JobFinishedEvent,
  JobOutcome,
  JobSchedulerRepeatOptions,
  JobStatus,
  JOB_STATUS,
  MetricsService,
  QueueErrorCode,
  QueueMetrics,
  QueueObserver,
  QueueObserverRegistry,
  QueueService,
  QUEUE_ERROR_CODES,
  TraceCarrier,
  WorkerOptions
} from '@bymax-one/nest-queue'
import type {
  JobStatus as SharedJobStatus,
  QueueErrorCode as SharedQueueErrorCode,
  QUEUE_ERROR_CODES as SHARED_QUEUE_ERROR_CODES
} from '@bymax-one/nest-queue/shared'

import type {
  BymaxQueueAdminModule,
  BymaxQueueAdminModuleOptions,
  IQueueAdminAuditSink,
  QueueActionContext,
  QueueActionsService,
  QueueAdminActor,
  QueueAdminAuditAction,
  QueueAdminAuditEvent,
  QueueAdminConfig,
  QueueAdminDeclaration,
  QueueAdminDefaultJobPolicy,
  QueueAdminJobState,
  QueueAdminPage,
  QueueInspectionService,
  JobSummary,
  JobDetail,
  QueueOverview,
  QueuePauseResult,
  RemoveJobResult,
  RequeueFailedParams,
  DiscardFailedParams,
  BulkActionResult,
  RetryJobResult
} from '@bymax-one/nest-queue/admin'

/** Exact (invariant) type equality — stricter than mutual assignability. */
type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false
/** Compiles only when the assertion holds; a false assertion is a type error. */
type Expect<T extends true> = T
/** One-way assignability — `A` is accepted wherever `B` is expected. */
type Extends<A, B> = A extends B ? true : false

// ---------------------------------------------------------------------------
// Module surface
// ---------------------------------------------------------------------------

// Both registration entry points resolve to a NestJS `DynamicModule` — consumers
// spread the result straight into an `imports` array.
export type _ForRoot = Expect<Equal<ReturnType<typeof BymaxQueueModule.forRoot>, DynamicModule>>
export type _ForRootAsync = Expect<
  Equal<ReturnType<typeof BymaxQueueModule.forRootAsync>, DynamicModule>
>
// `forRoot` takes the public options object directly — no resolved/internal shape
// leaks into the signature — and accepts the `isGlobal` extra on top of it.
type ForRootArg = Parameters<typeof BymaxQueueModule.forRoot>[0]
export type _ForRootAcceptsOptions = Expect<Extends<BymaxQueueModuleOptions, ForRootArg>>
export type _ForRootAcceptsIsGlobal = Expect<
  Extends<BymaxQueueModuleOptions & { isGlobal: true }, ForRootArg>
>

// Injection tokens are Symbols, not strings — a string token collides across
// libraries sharing a container.
export type _OptionsToken = Expect<Extends<typeof BYMAX_QUEUE_OPTIONS, symbol>>
export type _ClientToken = Expect<Extends<typeof BYMAX_QUEUE_REDIS_CLIENT, symbol>>
export type _ModeToken = Expect<Extends<typeof BYMAX_QUEUE_CONNECTION_MODE, symbol>>
export type _ResolvedToken = Expect<Extends<typeof BYMAX_QUEUE_RESOLVED_OPTIONS, symbol>>

// ---------------------------------------------------------------------------
// Producer API — the generics must reach the returned Job
// ---------------------------------------------------------------------------

interface WelcomePayload {
  userId: string
}
interface WelcomeResult {
  delivered: boolean
}

declare const queueService: QueueService
declare const bulk: readonly BulkJob<WelcomePayload>[]

/**
 * `enqueue<TData, TResult>` threads BOTH parameters into the resolved Job, so a
 * consumer reads `job.data.userId` and `job.returnvalue.delivered` without a cast.
 */
export const enqueued = queueService.enqueue<WelcomePayload, WelcomeResult>('welcome', 'send', {
  userId: 'u1'
})
export type _Enqueue = Expect<Equal<typeof enqueued, Promise<Job<WelcomePayload, WelcomeResult>>>>

/**
 * `getJob` resolves to `null` — never `undefined` — for a missing job, so the
 * documented `=== null` narrowing holds.
 */
export const fetched = queueService.getJob<WelcomePayload, WelcomeResult>('welcome', '42')
export type _GetJob = Expect<
  Equal<typeof fetched, Promise<Job<WelcomePayload, WelcomeResult> | null>>
>

// The status filter is the five-member union, not a bare `string`: a typo is a
// compile error rather than a query that silently returns nothing.
/** `enqueueTimeoutMs` is the optional fifth constructor argument of `FlowService`. */
export type _FlowServiceDeadlineArg = Expect<
  Equal<ConstructorParameters<typeof FlowService>[4], number | undefined>
>

export type _GetJobsStatusArg = Expect<Equal<Parameters<QueueService['getJobs']>[1], JobStatus>>

/**
 * Bulk input is a readonly array — the service cannot mutate a caller's batch —
 * and the generics reach the created jobs just like the single-job path.
 */
export const bulkEnqueued = queueService.enqueueBulk<WelcomePayload, WelcomeResult>('welcome', bulk)
export type _EnqueueBulk = Expect<
  Equal<typeof bulkEnqueued, Promise<Job<WelcomePayload, WelcomeResult>[]>>
>

// `BulkJob.options` is optional; `name` and `data` are not.
export type _BulkJobShape = Expect<
  Equal<keyof BulkJob<WelcomePayload>, 'name' | 'data' | 'options'>
>

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

// Every status is a required key of the counts record — a partial snapshot would
// force consumers into `?? 0` at every read site.
export type _MetricsCounts = Expect<Equal<QueueMetrics['counts'], Record<JobStatus, number>>>
export type _MetricsCollectedAt = Expect<Equal<QueueMetrics['collectedAt'], string>>

// The depth bound is an option of `metrics`, and the bounded read takes nothing and answers the
// same list as `getAll`.
export type _MetricsOptions = Expect<
  Equal<
    NonNullable<BymaxQueueModuleOptions['metrics']>,
    { enabled?: boolean; cacheTtlMs?: number; collectTimeoutMs?: number }
  >
>
export type _GetAllWithinBound = Expect<
  Equal<MetricsService['getAllWithinBound'], MetricsService['getAll']>
>

// ---------------------------------------------------------------------------
// Status constants
// ---------------------------------------------------------------------------

// The union and the constant object stay in sync in BOTH directions: adding a
// member to one without the other breaks here.
export type _JobStatusUnion = Expect<
  Equal<JobStatus, 'waiting' | 'active' | 'completed' | 'failed' | 'delayed'>
>
export type _JobStatusConstCoversUnion = Expect<
  Equal<(typeof JOB_STATUS)[keyof typeof JOB_STATUS], JobStatus>
>

// ---------------------------------------------------------------------------
// Error codes
// ---------------------------------------------------------------------------

// The code union is derived from the catalog, so a new entry widens the union
// automatically and an exhaustive `switch` in consumer code stops compiling.
export type _ErrorCodeUnion = Expect<
  Equal<QueueErrorCode, (typeof QUEUE_ERROR_CODES)[keyof typeof QUEUE_ERROR_CODES]>
>

// The server barrel re-exports the shared catalog rather than declaring a second
// copy — two catalogs would drift and consumers comparing across subpaths would
// silently never match.
export type _SharedErrorCodesIdentity = Expect<
  Equal<typeof QUEUE_ERROR_CODES, typeof SHARED_QUEUE_ERROR_CODES>
>
export type _SharedErrorCodeType = Expect<Equal<QueueErrorCode, SharedQueueErrorCode>>
export type _SharedJobStatusType = Expect<Equal<JobStatus, SharedJobStatus>>

// ---------------------------------------------------------------------------
// Job Schedulers — the recurring-jobs union consumers construct
// ---------------------------------------------------------------------------

// Both arms are constructible, each with only its own optional fields.
export type _CronArm = Expect<
  Extends<{ pattern: '0 3 * * *'; tz: 'America/Sao_Paulo'; limit: 10 }, JobSchedulerRepeatOptions>
>
export type _IntervalArm = Expect<
  Extends<{ every: 60_000; offset: 500; limit: 10 }, JobSchedulerRepeatOptions>
>
// The cron and interval arms together account for the WHOLE union — a third arm
// would be a recurrence mode `validateJobSchedulerOptions` does not know how to
// check, and it would reach BullMQ unvalidated.
export type _UnionIsExactlyTwoArms = Expect<
  Equal<
    | Extract<JobSchedulerRepeatOptions, { pattern: string }>
    | Extract<JobSchedulerRepeatOptions, { every: number }>,
    JobSchedulerRepeatOptions
  >
>

// `pattern` is a plain string: cron validation is BullMQ's `cron-parser` at
// runtime, never a template-literal type that would reject valid 6-field patterns.
export type _CronPatternIsString = Expect<
  Equal<Extract<JobSchedulerRepeatOptions, { pattern: string }>['pattern'], string>
>
// The interval arm is milliseconds — a number, never a duration string.
export type _IntervalIsNumber = Expect<
  Equal<Extract<JobSchedulerRepeatOptions, { every: number }>['every'], number>
>

// ---------------------------------------------------------------------------
// Async options: the factory a consumer is documented to write must be
// assignable to the exported interface.
//
// This is pinned because it was not, and nothing caught it. The interface
// declared `(...args: unknown[])`, and a parameter typed `unknown` accepts no
// narrower parameter under `strictFunctionTypes` — so `useFactory: (client:
// Redis) => …`, the form the README and the module's own `@example` both show,
// failed against `BymaxQueueModuleAsyncOptions` while compiling fine when
// passed inline to `forRootAsync` (which NestJS types through
// `ASYNC_OPTIONS_TYPE`). An exported type that rejects the documented usage of
// the thing it describes is a defect in the published surface, and only a
// consumer who annotates the object rather than inlining it would have hit it.
// ---------------------------------------------------------------------------

/** Stand-in for an injected provider; any nominal object type would do. */
interface InjectedClient {
  readonly connect: () => void
}

// The documented shape: a factory naming the type it expects to be injected.
export type _AsyncFactoryAcceptsTypedParameter = Expect<
  Extends<
    { useFactory: (client: InjectedClient) => BymaxQueueModuleOptions },
    BymaxQueueModuleAsyncOptions
  >
>

// An async factory is equally acceptable — the return type is a union with the promise.
export type _AsyncFactoryAcceptsPromise = Expect<
  Extends<
    { useFactory: (client: InjectedClient) => Promise<BymaxQueueModuleOptions> },
    BymaxQueueModuleAsyncOptions
  >
>

// Several injected providers, in the order `inject` declares them.
export type _AsyncFactoryAcceptsSeveralParameters = Expect<
  Extends<
    { useFactory: (client: InjectedClient, prefix: string) => BymaxQueueModuleOptions },
    BymaxQueueModuleAsyncOptions
  >
>

// A factory that injects nothing.
export type _AsyncFactoryAcceptsZeroParameters = Expect<
  Extends<{ useFactory: () => BymaxQueueModuleOptions }, BymaxQueueModuleAsyncOptions>
>

// The factory stays CALLABLE with arguments. Method syntax buys the bivariance
// that makes the cases above assignable; a `never[]` rest parameter would buy
// the same assignability and silently cost this, since `never` accepts no
// argument. NestJS calls the factory with the resolved `inject` values, and a
// consumer may call it directly in a unit test.
export type _AsyncFactoryStaysCallable = Expect<
  Equal<
    ReturnType<NonNullable<BymaxQueueModuleAsyncOptions['useFactory']>>,
    Promise<BymaxQueueModuleOptions> | BymaxQueueModuleOptions
  >
>
export type _AsyncFactoryAcceptsAnArgumentWhenCalled = Expect<
  Extends<[InjectedClient], Parameters<NonNullable<BymaxQueueModuleAsyncOptions['useFactory']>>>
>

// The pre-1.0.4 variadic form still fits: widening the parameter type kept every
// factory that already compiled, so no consumer has to touch working code.
export type _AsyncFactoryStillAcceptsVariadicUnknown = Expect<
  Extends<
    { useFactory: (...args: unknown[]) => BymaxQueueModuleOptions },
    BymaxQueueModuleAsyncOptions
  >
>

// The observer hooks a host implements: every hook is optional, and the process hook hands the
// carrier stored with the job as read-only.
export type _ObserverHooksAreOptional = Expect<Extends<Partial<QueueObserver>, QueueObserver>>
export type _OutcomeIsClosed = Expect<Equal<JobOutcome, 'completed' | 'failed' | 'retried'>>
export type _FinishedEventCarriesQueueOutcomeAndDuration = Expect<
  Equal<
    JobFinishedEvent,
    { readonly queue: string; readonly outcome: JobOutcome; readonly durationSeconds: number }
  >
>
export type _UnrunHookCarriesTheQueueOnly = Expect<
  Equal<
    Parameters<NonNullable<QueueObserver['jobFailedWithoutRun']>>,
    [event: { readonly queue: string }]
  >
>
export type _CarrierIsAStringRecord = Expect<Equal<TraceCarrier, Record<string, string>>>
export type _RegisterReturnsTheRemover = Expect<
  Equal<ReturnType<QueueObserverRegistry['register']>, () => void>
>

// The reader that tells a hand-back from a failure answers a closed set, or nothing.
export type _HandBackIsClosed = Expect<
  Equal<HandBack, 'delayed' | 'waiting_children' | 'rate_limited' | 'waiting'>
>
export type _HandBackOfAnswersTheClosedSet = Expect<
  Equal<ReturnType<typeof handBackOf>, HandBack | undefined>
>

// The readiness ping answers a closed status and the connection mode, and its type is reachable
// from the method alone.
type PingAnswer = Awaited<ReturnType<ConnectionResolver['ping']>>
export type _PingStatusIsClosed = Expect<Equal<PingAnswer['status'], 'up' | 'down'>>
export type _PingDetailsNameTheMode = Expect<Equal<keyof PingAnswer['details'], 'mode'>>

// ---------------------------------------------------------------------------
// Worker options
// ---------------------------------------------------------------------------

/** `maxStalledCount` is published as an optional `number`. */
export type _MaxStalledCountIsAnOptionalNumber = Expect<
  Equal<Pick<WorkerOptions, 'maxStalledCount'>, { maxStalledCount?: number }>
>

// ---------------------------------------------------------------------------
// Inspection reads on the queue service
// ---------------------------------------------------------------------------

export type _RetryJobAnswer = Expect<
  Equal<Awaited<ReturnType<QueueService['retryJob']>>, 'retried' | 'missing' | 'not-failed'>
>
export type _RetryJobArgs = Expect<Equal<Parameters<QueueService['retryJob']>, [string, string]>>
export type _RemoveJobAnswer = Expect<
  Equal<Awaited<ReturnType<QueueService['removeJob']>>, 'removed' | 'missing' | 'not-removable'>
>
export type _RemoveJobArgs = Expect<Equal<Parameters<QueueService['removeJob']>, [string, string]>>
export type _IsPausedAnswer = Expect<Equal<ReturnType<QueueService['isPaused']>, Promise<boolean>>>
export type _DelayedRunAtAnswer = Expect<
  Equal<Awaited<ReturnType<QueueService['getDelayedRunAt']>>, ReadonlyMap<string, number>>
>
export type _DelayedRunAtIds = Expect<
  Equal<Parameters<QueueService['getDelayedRunAt']>[1], readonly string[]>
>
export type _DelayUntilIsOptional = Expect<Equal<JobSummary['delayUntil'], string | undefined>>
export type _JobCountsAnswer = Expect<
  Equal<
    Awaited<ReturnType<QueueService['getJobCounts']>>[
      | 'waiting'
      | 'active'
      | 'delayed'
      | 'prioritized'
      | 'waiting-children'
      | 'completed'
      | 'failed'
      | 'paused'],
    number
  >
>

// ---------------------------------------------------------------------------
// Administration subpath
// ---------------------------------------------------------------------------

export type _AdminForRoot = Expect<
  Equal<ReturnType<typeof BymaxQueueAdminModule.forRoot>, DynamicModule>
>
export type _AdminForRootAsync = Expect<
  Equal<ReturnType<typeof BymaxQueueAdminModule.forRootAsync>, DynamicModule>
>
export type _AdminJobStates = Expect<
  Equal<
    QueueAdminJobState,
    | 'waiting'
    | 'active'
    | 'delayed'
    | 'prioritized'
    | 'waiting-children'
    | 'completed'
    | 'failed'
    | 'paused'
  >
>
export type _AdminPageItems = Expect<
  Equal<QueueAdminPage<JobSummary>['items'], readonly JobSummary[]>
>
export type _AdminPageCursor = Expect<
  Equal<QueueAdminPage<JobSummary>['nextCursor'], string | null>
>
export type _AdminListQueues = Expect<
  Equal<ReturnType<QueueInspectionService['listQueues']>, Promise<readonly QueueOverview[]>>
>
export type _AdminOverviewPolicy = Expect<
  Equal<QueueOverview['defaultJobPolicy'], QueueAdminDefaultJobPolicy | null>
>
export type _AdminGetJob = Expect<
  Equal<ReturnType<QueueInspectionService['getJob']>, Promise<JobDetail>>
>
export type _AdminDescribeConfigIsSync = Expect<
  Equal<ReturnType<QueueInspectionService['describeConfig']>, QueueAdminConfig>
>

export type _AdminDeclarationIsActionable = Expect<
  Equal<QueueAdminDeclaration['isActionable'], boolean | undefined>
>
export type _AdminConfigQueueIsActionable = Expect<
  Equal<QueueAdminConfig['queues'][number]['isActionable'], boolean>
>
export type _AdminOverviewIsActionable = Expect<Equal<QueueOverview['isActionable'], boolean>>
export type _AdminActorShape = Expect<
  Equal<QueueAdminActor, { readonly id: string; readonly tenantId?: string }>
>
export type _AdminContextShape = Expect<
  Equal<QueueActionContext, { readonly actor: QueueAdminActor }>
>
export type _AdminAuditEvent = Expect<
  Equal<
    QueueAdminAuditEvent,
    {
      readonly action: QueueAdminAuditAction
      readonly queueName: string | null
      readonly jobId: string | null
      readonly actor: QueueAdminActor
      readonly at: string
      readonly phase: 'completed' | 'failed'
      readonly affectedCount: number | null
      readonly isDryRun: boolean
      readonly errorCode: string | null
    }
  >
>
export type _AdminAuditAction = Expect<
  Equal<
    QueueAdminAuditAction,
    'pause' | 'resume' | 'retry_job' | 'remove_job' | 'requeue_failed' | 'discard_failed'
  >
>
export type _AdminAuditSink = Expect<
  Equal<IQueueAdminAuditSink['record'], (event: QueueAdminAuditEvent) => void | Promise<void>>
>
export type _AdminAuditOption = Expect<
  Equal<BymaxQueueAdminModuleOptions['audit'], IQueueAdminAuditSink | undefined>
>
export type _AdminConfigAudit = Expect<Equal<QueueAdminConfig['isAuditConfigured'], boolean>>
export type _AdminPause = Expect<
  Equal<ReturnType<QueueActionsService['pauseQueue']>, Promise<QueuePauseResult>>
>
export type _AdminResume = Expect<
  Equal<ReturnType<QueueActionsService['resumeQueue']>, Promise<QueuePauseResult>>
>
export type _AdminPauseResult = Expect<
  Equal<QueuePauseResult, { readonly name: string; readonly isPaused: boolean }>
>
export type _AdminRetry = Expect<
  Equal<ReturnType<QueueActionsService['retryJob']>, Promise<RetryJobResult>>
>
export type _AdminRetryResult = Expect<
  Equal<RetryJobResult, { readonly id: string; readonly state: 'waiting' }>
>
export type _AdminRemove = Expect<
  Equal<ReturnType<QueueActionsService['removeJob']>, Promise<RemoveJobResult>>
>
export type _AdminRemoveResult = Expect<
  Equal<RemoveJobResult, { readonly id: string; readonly status: 'removed' | 'missing' }>
>

export type _AdminRequeue = Expect<
  Equal<ReturnType<QueueActionsService['requeueFailed']>, Promise<BulkActionResult>>
>
export type _AdminDiscard = Expect<
  Equal<ReturnType<QueueActionsService['discardFailed']>, Promise<BulkActionResult>>
>
export type _AdminRequeueParams = Expect<
  Equal<
    RequeueFailedParams,
    {
      readonly limit?: number
      readonly olderThan?: string
      readonly isDryRun?: boolean
    }
  >
>
export type _AdminDiscardParams = Expect<
  Equal<
    DiscardFailedParams,
    {
      readonly limit?: number
      readonly olderThanMs?: number
      readonly isDryRun?: boolean
    }
  >
>
export type _AdminBulkResult = Expect<
  Equal<
    BulkActionResult,
    {
      readonly name: string
      readonly affectedCount: number
      readonly remainingCount: number
      readonly isComplete: boolean
      readonly isOutcomeKnown: boolean
      readonly isDryRun: boolean
    }
  >
>
export type _QueueBulkFailed = Expect<
  Equal<Parameters<QueueService['bulkFailed']>[1], 'requeue' | 'discard'>
>

// The capability names: a closed, frozen tuple, and the union of its members.
export type _CapabilityNames = Expect<
  Equal<
    typeof BYMAX_QUEUE_CAPABILITIES,
    readonly [
      'queue',
      'queue.flows',
      'queue.metrics',
      'queue.telemetry',
      'queue.admin',
      'queue.observability'
    ]
  >
>
export type _CapabilityName = Expect<
  Equal<BymaxQueueCapabilityName, (typeof BYMAX_QUEUE_CAPABILITIES)[number]>
>

// The contribution declared here and the one the core reads assign to each other. The core is a
// devDependency for this check only; the package imports nothing from it at runtime.
export type _ContributionToCore = Expect<Extends<LocalContribution, CoreContribution>>
export type _ContributionFromCore = Expect<Extends<CoreContribution, LocalContribution>>
