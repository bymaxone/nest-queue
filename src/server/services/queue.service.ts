/**
 * @fileoverview Base queue service — per-name Queue cache, typed enqueue/inspect,
 * uncached metrics, and control helpers over BullMQ.
 * @layer server/services
 */

import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common'
import {
  defaultRepeatStrategy,
  type Job,
  type JobsOptions,
  type JobType,
  Queue,
  type QueueOptions,
  type RepeatOptions
} from 'bullmq'
import { BYMAX_QUEUE_RESOLVED_OPTIONS } from '../bymax-queue.constants'
import type { ResolvedQueueOptions } from '../config/resolved-options'
import type { BulkJob } from '../interfaces/queue-job-data.interface'
import type { JobStatus } from '../../shared/types/job-status.types'
import type { QueueMetrics } from '../../shared/types/queue-metrics.types'
import type { JobSchedulerRepeatOptions } from '../../shared/types/job-scheduler-options.types'
import { ConnectionResolver, WAITING_STATUSES } from './connection-resolver.service'
import { QueueException } from '../errors/queue-exception'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'
import { validateJobSchedulerOptions } from '../utils/validate-job-scheduler-options'
import { attachDefaultErrorListener } from '../utils/attach-error-listener'
import { MAX_BULK_SIZE } from '../constants/default-options'
import { assertPageWindow } from '../utils/assert-page-window'
import { assertPrototypeClean } from '../connection/prototype-guard'
import { assertJobInputs } from '../utils/assert-job-inputs'
import { assertJobIds, assertKeyString, assertWellFormed } from '../utils/assert-well-formed'
import { readBulkJobs } from '../utils/read-bulk-jobs'
import { guarded, invalidRepeat } from '../config/guarded-read'
import { readKeysOf } from '../config/snapshot-options'
import type { BulkOutcome, BulkRequest } from '../utils/bulk-actions'
import { bulkRunner } from '../utils/bulk-actions'
import { removeSingleJob, retryFailedJob } from '../utils/job-actions'
import { isReservedJobId } from '../utils/reserved-job-ids'
import { withDeadline } from '../utils/with-deadline'
import { QueueObserverRegistry, type TraceCarrier } from '../observability/queue-observer'
import { withTraceMetadata } from '../observability/trace-carrier'
import {
  OFFLINE_REJECTION_MESSAGE,
  timeoutException,
  withCommandTimeoutCode
} from '../utils/command-timeout'
import { redactRedisError } from '../utils/redact-redis-error'
import { joinAll, own } from '../utils/bounded-wait'

/** Scores BullMQ reserves per millisecond in the delayed set: 12 bits of sequence below the time. */
const SCORE_SLOTS_PER_MS = 4096

/** The job states {@link QueueService.getJobCounts} reports, in the order it asks for them. */
const JOB_COUNT_STATES = [
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
  'completed',
  'failed',
  'paused'
] as const

/** One of the states {@link QueueService.getJobCounts} reports. */
type JobCountState = (typeof JOB_COUNT_STATES)[number]

/** A typed job in the library's public shape. */
type TypedJob<TData, TResult> = Job<TData, TResult>

/** Status filter accepted by {@link QueueService.cleanQueue}, matching BullMQ. */
type CleanableStatus = 'completed' | 'failed' | 'delayed' | 'wait' | 'active' | 'paused'

/**
 * Refuse a cron pattern BullMQ's parser cannot read, before Redis is asked.
 *
 * The parser throws a bare `Error` with no type and no `code`, and so does every Redis server
 * reply error (`READONLY`, `OOM`, `NOAUTH`, a script error), so the two cannot be told apart
 * after the write is attempted. The check therefore runs BullMQ's own repeat strategy, the
 * pure function `upsertJobScheduler` calls for a pattern, where any throw can only be the
 * pattern; no failure of the write that follows is relabelled as one. A consumer-supplied repeat
 * strategy replaces the parser, so the pattern is theirs to define and is not checked here.
 *
 * @param repeat - The pattern schedule being upserted.
 * @param queueOptions - The queue options the module resolved.
 * @throws {QueueException} `INVALID_REPEAT_OPTIONS` (400) when the pattern does not parse.
 */
function assertValidCron(
  repeat: JobSchedulerRepeatOptions,
  queueOptions: ResolvedQueueOptions['queueOptions']
): void {
  if (queueOptions.settings?.repeatStrategy !== undefined) return
  try {
    defaultRepeatStrategy(Date.now(), repeat)
  } catch {
    throw new QueueException(QUEUE_ERROR_CODES.INVALID_REPEAT_OPTIONS, HttpStatus.BAD_REQUEST, {
      reason: 'pattern must be a valid cron expression (5- or 6-field)'
    })
  }
}

/**
 * Every option BullMQ's `RepeatOptions` has, held to that type by the compiler, and `count`, which
 * BullMQ reads and not every supported version lists there. Each is read by name, once, so a schedule
 * the host built as a class with getters is sent as it was checked.
 */
export const REPEAT_OPTION_TABLE = {
  endDate: true,
  startDate: true,
  pattern: true,
  key: true,
  limit: true,
  every: true,
  immediately: true,
  count: true,
  offset: true,
  prevMillis: true,
  jobId: true,
  tz: true
} as const satisfies Record<keyof RepeatOptions, true> & Record<'count', true>
const REPEAT_OPTION_KEYS: readonly string[] = Object.keys(REPEAT_OPTION_TABLE)

/**
 * The central interaction point with BullMQ queues. Maintains a per-name `Queue`
 * cache, applies module defaults to every queue, and exposes typed helpers for
 * enqueueing, inspection, metrics, and lifecycle control.
 */
@Injectable()
export class QueueService {
  private readonly logger = new Logger(QueueService.name)
  readonly #queues = new Map<string, Queue>()
  /** Queues whose first call has already got past the client's ready-wait. */
  readonly #warm = new Set<string>()

  constructor(
    @Inject(ConnectionResolver) private readonly connection: ConnectionResolver,
    @Inject(BYMAX_QUEUE_RESOLVED_OPTIONS) private readonly options: ResolvedQueueOptions,
    @Optional()
    @Inject(QueueObserverRegistry)
    private readonly observers?: QueueObserverRegistry
  ) {}

  /**
   * Run an enqueue inside the observers' spans. The trace headers they write are stored with the job
   * by `stamp`, unless BullMQ's own telemetry is configured, which stores its own.
   */
  private observed<T>(
    queueName: string,
    jobName: string | undefined,
    run: (carrier: TraceCarrier) => Promise<T>
  ): Promise<T> {
    if (this.observers === undefined) return run({})
    assertWellFormed(queueName, 'queueName')
    const info = jobName === undefined ? { queue: queueName } : { queue: queueName, job: jobName }
    return this.observers.traceEnqueue(info, run)
  }

  /** The options to send BullMQ: the checked ones, with the trace headers when they are to be stored. */
  private stamp(options: JobsOptions | undefined, carrier: TraceCarrier): JobsOptions | undefined {
    return this.options.telemetry === undefined ? withTraceMetadata(options, carrier) : options
  }

  /**
   * Return the cached `Queue` for `queueName`, or create one with the module
   * defaults applied. Subsequent calls with the same name return the same
   * instance.
   *
   * The returned `Queue` is BullMQ's own and is an escape hatch: calls made on it directly skip every
   * check this service makes (well-formed ids, option values, the per-call deadline). Prefer the
   * service methods; a caller that uses the handle is responsible for what it sends.
   *
   * @param queueName - Unique queue name (used as the Redis key prefix).
   * @param overrides - Optional per-queue option overrides. `connection` and `prefix` are never
   *   taken from here, even by a caller that casts past the type: every queue shares the module's.
   */
  getOrCreateQueue<TData = unknown, TResult = unknown>(
    queueName: string,
    overrides?: Partial<Omit<QueueOptions, 'connection' | 'prefix'>>
  ): Queue<TData, TResult> {
    assertWellFormed(queueName, 'queueName')
    const existing = this.#queues.get(queueName)
    // The cache is keyed by name and holds default-generic Queues; the caller
    // declares the payload generics, which BullMQ's invariant generics cannot
    // narrow structurally. The cast re-projects the runtime Queue onto the
    // requested generics (data shape is unchanged at runtime).
    if (existing) return existing as unknown as Queue<TData, TResult>

    const queue = this.buildQueue(queueName, overrides)
    this.#queues.set(queueName, queue)
    return queue as unknown as Queue<TData, TResult>
  }

  /** Build a queue on the module's connection and prefix, with the fallback `error` listener. */
  private buildQueue(
    queueName: string,
    overrides?: Partial<Omit<QueueOptions, 'connection' | 'prefix'>>
  ): Queue {
    const queue = new Queue(queueName, {
      defaultJobOptions: this.options.defaultJobOptions,
      ...this.options.queueOptions,
      ...(this.options.telemetry ? { telemetry: this.options.telemetry } : {}),
      ...overrides,
      // After the overrides: the type omits these two, but a JavaScript caller or a cast can still
      // send them, and a queue on another prefix or connection is one no worker of this module reads.
      connection: this.connection.getClient(),
      prefix: this.options.prefix
    })
    attachDefaultErrorListener(queue, this.logger, 'Queue', queueName)
    return queue
  }

  /**
   * Run one Redis call under the per-call deadline (`enqueueTimeoutMs`), reporting every way Redis
   * can fail to answer as the documented `CONNECTION_TIMEOUT`: the deadline passing, an ioredis
   * command timeout, or a call refused because the connection is down.
   *
   * The first call on a queue name waits for the client to be ready through ONE wait shared by all
   * callers, instead of letting BullMQ start its own unbounded wait per call, so a caller that
   * polls through an outage does not pile up listeners. The call runs only if it is still within
   * its deadline when the client is ready; a caller that was told it timed out never has its call
   * run later, which would turn its retry into a duplicate.
   *
   * A call of several steps is handed `live`, which reports whether the caller is still waiting. It
   * checks `live` in the turn that starts each write, with no await between the check and the
   * write, so a read that answers after the deadline cannot start one. A write already in flight
   * when the deadline passes is not cancelled: the caller then holds a timeout for an outcome it
   * does not know.
   */
  private call<T>(
    operation: string,
    queueName: string,
    run: (live: () => boolean, left: () => number) => Promise<T>
  ): Promise<T> {
    assertKeyString(queueName, 'queueName')
    const due = Date.now() + this.options.enqueueTimeoutMs
    const left = (): number => due - Date.now()
    let expired = false
    const attempt = async (): Promise<T> => {
      await own(this.afterReady(queueName))
      // The deadline already rejected the caller; this rejection is absorbed and nothing reads it.
      if (expired) throw new Error()
      // Once more, in the turn that makes the call: the awaits before it (the wait for the client,
      // the observer hooks) leave room for a key to be planted after the guard at the entry.
      assertPrototypeClean()
      const value = await own(run(() => !expired, left))
      // What Redis answered is returned only after the guard: the return reads a `then` planted while
      // the call was in flight.
      assertPrototypeClean()
      return value
    }
    const guarded = withDeadline(attempt(), this.options.enqueueTimeoutMs, () => {
      expired = true
      return timeoutException(operation, this.options.enqueueTimeoutMs)
    })
    return withCommandTimeoutCode(
      operation,
      () => this.connection.getClient().options.commandTimeout ?? this.options.commandTimeoutMs,
      guarded
    )
  }

  /** Settle when a call on `queueName` may start: at once for a queue that has been used before. */
  private async afterReady(queueName: string): Promise<void> {
    if (this.#warm.has(queueName)) return
    await this.connection.awaitReady()
    this.#warm.add(queueName)
  }

  /** Resolve the raw cached queue (default generics) for internal delegation. */
  private queueFor(queueName: string): Queue {
    return this.getOrCreateQueue(queueName)
  }

  /**
   * Run one read on `queueName` under the per-call deadline. A queue this process holds answers it.
   * For any other name a queue is opened for this one read and closed after it, and is never
   * cached: a cached queue would pin the module defaults, and a later
   * `getOrCreateQueue(name, overrides)` would be handed it with its overrides silently dropped.
   * Closing a queue that was given the shared client leaves that client open.
   */
  private async read<T>(
    operation: string,
    queueName: string,
    read: (queue: Queue) => Promise<T>
  ): Promise<T> {
    const answered = await this.call(operation, queueName, () => this.readOn(queueName, read))
    return answered.value
  }

  /**
   * The read itself, answered in a holder with no prototype. The value crosses an async return, which
   * looks up `then` on an object it resolves with, and a `then` planted on `Object.prototype` while
   * Redis answered would decide the result before the guard that follows the call could refuse it.
   */
  private async readOn<T>(
    queueName: string,
    read: (queue: Queue) => Promise<T>
  ): Promise<{ readonly value: T }> {
    const held = this.#queues.get(queueName)
    // The call has waited for the client by now unless the name was used before, which skips that
    // wait. With the connection down, the read is refused here as ioredis refuses a command on a held
    // queue: opening a queue first would wait out the whole deadline, once for every name a scrape reads.
    if (!held && WAITING_STATUSES.has(this.connection.getClient().status)) {
      throw new Error(OFFLINE_REJECTION_MESSAGE)
    }
    const queue = held ?? this.buildQueue(queueName)
    try {
      const holder = Object.create(null) as { value: T }
      holder.value = await own(read(queue))
      return holder
    } finally {
      if (!held) await this.closeQuietly(queue)
    }
  }

  /** Close a queue opened for one read; one that fails to close is not worth losing the answer for. */
  private async closeQuietly(queue: Queue): Promise<void> {
    try {
      await own(queue.close())
    } catch {
      // The read has its answer.
    }
  }

  /**
   * Add a single job to a queue. The queue is created lazily if needed.
   *
   * Delivery is **at-least-once** — a handler may run more than once for the same
   * job (worker crash, lock expiry, or a shutdown that outlasts the drain budget). Make handlers
   * idempotent: use an idempotency key on writes, prefer upserts over inserts, or
   * keep an "already-processed" marker keyed by `job.id`.
   *
   * `options` surfaces BullMQ natives directly — including `jobId` (idempotent
   * insert: a second add with the same id is a no-op while the first exists) and
   * `deduplication` (windowed deduplication). The library writes no deduplication
   * code; BullMQ owns the behavior. The deduplication key is independent of
   * `jobId`, so both can be set together or apart. Both collapse duplicate
   * **producers** and do not change the at-least-once guarantee on the
   * **consumer** side.
   *
   * The deduplication `id` is a shared key across the queue, so a multi-tenant
   * producer MUST scope it by tenant: keyed on the value alone
   * (`` `reindex:${term}` ``), tenant A enqueuing a term suppresses tenant B's job
   * for the same term.
   *
   * Scoping alone is not enough. Two variable fields joined by a delimiter that
   * either may contain do not produce a unique key: with `` `${tenantId}:${term}` ``,
   * the pairs `('a', 'b:c')` and `('a:b', 'c')` both yield `a:b:c`. Percent-encode
   * every variable field so the delimiter cannot appear inside one:
   * `` `${encodeURIComponent(tenantId)}:${encodeURIComponent(term)}` ``.
   *
   * Deduplication modes (`deduplication: { id, ttl?, extend?, replace?, keepLastIfActive? }`):
   *  - Simple `{ id }` — collapse duplicates until the in-flight job completes or fails.
   *  - Throttle `{ id, ttl }` — ignore duplicates for `ttl` milliseconds.
   *  - Debounce `{ id, ttl, extend: true, replace: true }` — keep only the latest
   *    data; each duplicate resets the TTL.
   *  - keep-last-if-active `{ id, keepLastIfActive: true }` — while a job is active,
   *    store the latest data and run a single follow-up when it finishes.
   *
   * @param queueName - Target queue (created lazily if absent).
   * @param jobName - Job identifier used by `@Process` to dispatch.
   * @param data - Typed job payload.
   * @param options - Per-job BullMQ options (priority, delay, `jobId`, `deduplication`, ...).
   * @returns The job BullMQ returned. When a custom `jobId` already exists, or a `deduplication`
   *   rule keeps the job already there (one with `replace` swaps it for the new job), nothing new
   *   is added: BullMQ answers with the id of the EXISTING job and the data and options of THIS
   *   call, so the returned object does not describe what is stored. Call
   *   {@link QueueService.getJob} when you need the stored job.
   * @example Throttle: at most one reindex per term every 5 seconds. Both variable
   *   fields are percent-encoded, so no other tenant/term pair can build this key.
   *   const dedupId = `${encodeURIComponent(tenantId)}:reindex:${encodeURIComponent(term)}`
   *   await queueService.enqueue('search', 'reindex', { term }, {
   *     deduplication: { id: dedupId, ttl: 5_000 },
   *   })
   */
  async enqueue<TData = unknown, TResult = unknown>(
    queueName: string,
    jobName: string,
    data: TData,
    options?: JobsOptions
  ): Promise<TypedJob<TData, TResult>> {
    assertPrototypeClean()
    assertWellFormed(jobName, 'jobName')
    const checked = assertJobInputs(options, 'options')
    const job = await this.observed(queueName, jobName, (carrier) =>
      this.call('enqueue', queueName, () =>
        this.queueFor(queueName).add(jobName, data, this.stamp(checked, carrier))
      )
    )
    return job
  }

  /**
   * Enqueue multiple jobs in a single Redis roundtrip. The batch is bounded by
   * {@link MAX_BULK_SIZE} to guard against a self-inflicted memory spike; any
   * failure is wrapped in a `QueueException`. Delivery is at-least-once, so every
   * job's handler must be idempotent (see {@link QueueService.enqueue}).
   *
   * @param queueName - Target queue.
   * @param jobs - Job descriptors (length must not exceed the bulk size cap).
   * @returns The jobs BullMQ returned, in input order. An entry whose custom `jobId` already
   *   exists is not added again: it carries the EXISTING id with the data of this call, as for
   *   {@link QueueService.enqueue}.
   */
  async enqueueBulk<TData = unknown, TResult = unknown>(
    queueName: string,
    jobs: readonly BulkJob<TData>[]
  ): Promise<TypedJob<TData, TResult>[]> {
    assertPrototypeClean()
    const copied = readBulkJobs(jobs, MAX_BULK_SIZE)
    const checked = copied.map((job, index) => {
      assertWellFormed(job.name, `jobs[${String(index)}].name`)
      return assertJobInputs(job.options, `jobs[${String(index)}].options`)
    })
    try {
      const created = await this.observed(queueName, undefined, (carrier) =>
        this.call('enqueueBulk', queueName, () =>
          this.queueFor(queueName).addBulk(
            copied.map((job, index) => {
              const opts = this.stamp(checked[index], carrier)
              return { name: job.name, data: job.data, ...(opts === undefined ? {} : { opts }) }
            })
          )
        )
      )
      return created
    } catch (err) {
      // A timeout and a full Redis already carry their own code and status; only the rest is wrapped.
      if (err instanceof QueueException && PASSED_THROUGH.has(errorCodeOf(err))) {
        throw err
      }
      // The text of the failure can name the host or the server: it is the cause, never the response.
      throw Object.assign(
        new QueueException(
          QUEUE_ERROR_CODES.BULK_ENQUEUE_FAILED,
          HttpStatus.INTERNAL_SERVER_ERROR,
          {
            operation: 'enqueueBulk'
          }
        ),
        { cause: redactRedisError(err) }
      )
    }
  }

  /**
   * Fetch a job by id. Returns `null` when the job does not exist.
   *
   * @param queueName - Target queue.
   * @param jobId - The job identifier.
   */
  async getJob<TData = unknown, TResult = unknown>(
    queueName: string,
    jobId: string
  ): Promise<TypedJob<TData, TResult> | null> {
    // A reserved id can never be a job, so there is nothing to read; the key under it is not a job hash.
    assertWellFormed(jobId, 'jobId')
    if (isReservedJobId(jobId)) return null
    const job = await this.read('getJob', queueName, (queue) => queue.getJob(jobId))
    return (job as TypedJob<TData, TResult> | undefined) ?? null
  }

  /**
   * Fetch jobs in a given status with pagination.
   *
   * @param queueName - Target queue.
   * @param status - Status filter.
   * @param start - Starting index (inclusive). Default: 0.
   * @param end - Ending index (inclusive). Default: 50. The window may span at most
   *   `MAX_JOBS_PAGE_SIZE` (1000) jobs, and BullMQ's `-1` (everything) is refused.
   * @throws {QueueException} `INVALID_OPTIONS` when the window is not a bounded range of integers.
   */
  async getJobs<TData = unknown, TResult = unknown>(
    queueName: string,
    status: JobStatus,
    start = 0,
    end = 50
  ): Promise<TypedJob<TData, TResult>[]> {
    assertPageWindow('getJobs', 'jobs', start, end)
    const jobs = await this.read('getJobs', queueName, (queue) =>
      queue.getJobs([status], start, end)
    )
    return jobs
  }

  /**
   * Return an uncached snapshot of job counts grouped by status.
   *
   * @param queueName - Target queue.
   */
  async getMetrics(queueName: string): Promise<QueueMetrics> {
    const counts = await this.read('getMetrics', queueName, (queue) =>
      queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed')
    )
    return {
      queue: queueName,
      counts: counts as QueueMetrics['counts'],
      collectedAt: new Date().toISOString()
    }
  }

  /**
   * Report whether a queue is paused, under the same per-call deadline and error mapping as every
   * other call. A queue that has never been used reports `false`.
   *
   * @param queueName - Target queue.
   * @returns `true` while the queue is paused.
   * @example
   * const paused = await queues.isPaused('email')
   */
  async isPaused(queueName: string): Promise<boolean> {
    return this.read('isPaused', queueName, (queue) => queue.isPaused())
  }

  /**
   * Return an uncached count of the jobs in every state BullMQ keeps, under the same per-call
   * deadline and error mapping as every other call. Unlike {@link QueueService.getMetrics} it also
   * counts the `prioritized`, `waiting-children` and `paused` states. A state Redis does not report
   * counts as `0`.
   *
   * @param queueName - Target queue.
   * @returns The number of jobs in each state.
   * @example
   * const { waiting, paused } = await queues.getJobCounts('email')
   */
  async getJobCounts(queueName: string): Promise<Record<JobCountState, number>> {
    // `paused` is a list BullMQ counts but its type for a state does not name, so the names are
    // sent as the plain strings the call reads.
    const counts = await this.read('getJobCounts', queueName, (queue) =>
      queue.getJobCounts(...(JOB_COUNT_STATES as readonly JobType[]))
    )
    const result = {} as Record<JobCountState, number>
    for (const state of JOB_COUNT_STATES) result[state] = counts[state] ?? 0
    return result
  }

  /**
   * When each of the given delayed jobs is due, in epoch milliseconds. BullMQ keeps no run-at time
   * on the job: a delayed job's score in the delayed set is its run-at time times 4096, plus a
   * sequence number that orders jobs due in the same millisecond. A job that is not in the delayed
   * set, or whose score is not a finite number, is left out of the answer.
   *
   * @param queueName - Target queue.
   * @param jobIds - Ids to look up: an array of at most 1000 well-formed strings, else `INVALID_OPTIONS`.
   * @returns The run-at time of each id found, by id.
   * @example
   * const due = await queues.getDelayedRunAt('email', ['17'])
   */
  async getDelayedRunAt(
    queueName: string,
    jobIds: readonly string[]
  ): Promise<ReadonlyMap<string, number>> {
    const due = new Map<string, number>()
    if (assertJobIds(jobIds).length === 0) return due
    const scores = await this.read('getDelayedRunAt', queueName, async (queue) => {
      const client = await queue.getBackend().client
      const key = queue.toKey('delayed')
      // The reads go out together and are joined through owned awaits, never through `Promise.all`.
      const pending = jobIds.map((id) => client.zscore(key, id))
      await joinAll(pending)
      const answers: (string | null)[] = []
      for (const read of pending) answers.push(await own(read))
      return answers
    })
    jobIds.forEach((id, index) => {
      const score = Number(scores[index])
      // A job that is not in the set answers `null`, which `Number` would read as zero.
      if (scores[index] !== null && Number.isFinite(score)) {
        due.set(id, (score - (score % SCORE_SLOTS_PER_MS)) / SCORE_SLOTS_PER_MS)
      }
    })
    return due
  }

  /**
   * Create or update a Job Scheduler — the current BullMQ recurring-jobs API.
   * Idempotent by `schedulerId`: BullMQ performs an atomic `override: true`
   * upsert, so re-registering on every boot updates the schedule in place and
   * never duplicates it. This supersedes the repeatable-jobs surface removed in
   * BullMQ v6.
   *
   * The schedule is validated first, and a cron pattern BullMQ's parser rejects
   * is `INVALID_REPEAT_OPTIONS` (400) before Redis is asked; any other failure
   * is not relabelled as one.
   *
   * @param queueName - Target queue.
   * @param schedulerId - Stable, unique scheduler identifier (the upsert key).
   * @param repeat - Cron `pattern` OR `every` (ms), plus optional tz/limit/start/end.
   * @param template - Optional job template; `name` defaults to `schedulerId`, `data` to `{}`.
   * @returns The first scheduled (delayed) job, or `undefined`.
   * @throws {QueueException} `INVALID_REPEAT_OPTIONS` (400) for an invalid schedule.
   */
  async upsertJobScheduler<TData = unknown, TResult = unknown>(
    queueName: string,
    schedulerId: string,
    repeat: JobSchedulerRepeatOptions,
    template?: { name?: string; data?: TData; opts?: JobsOptions }
  ): Promise<Job<TData, TResult> | undefined> {
    assertPrototypeClean()
    // The schedule and the template are the host's: each is read once, here, and what is checked is what
    // BullMQ is sent, even from a getter that answers differently the second time.
    const given = guarded(
      'the schedule',
      () => ({
        repeat: readKeysOf(repeat, REPEAT_OPTION_KEYS),
        template: readKeysOf(template, ['name', 'data', 'opts'])
      }),
      invalidRepeat
    )
    repeat = given.repeat
    template = given.template
    assertWellFormed(schedulerId, 'schedulerId')
    assertWellFormed(template?.name, 'template.name')
    validateJobSchedulerOptions(repeat)
    // BullMQ keys a scheduler by `schedulerId` alone and builds no key from these two. They are
    // refused when ill-formed all the same, so that reading them later cannot make two strings one key.
    // The public schedule type does not name these two; a JavaScript caller or a cast can still send them.
    const untyped: Readonly<Record<string, unknown>> = repeat
    assertWellFormed(untyped.key, 'repeat.key')
    assertWellFormed(untyped.jobId, 'repeat.jobId')
    const templateOptions = assertJobInputs(template?.opts, 'template.opts')
    // The cache holds default-generic queues; the caller declares the payload
    // generics, which BullMQ's invariant `ExtractDataType` cannot narrow. The
    // returned job is re-projected onto the requested generics (unchanged at runtime).
    const queue = this.queueFor(queueName)
    const jobTemplate = {
      name: template?.name ?? schedulerId,
      data: template?.data ?? {},
      ...(templateOptions === undefined ? {} : { opts: templateOptions })
    }
    if ('pattern' in repeat) assertValidCron(repeat, this.options.queueOptions)
    const job = await this.call('upsertJobScheduler', queueName, () =>
      queue.upsertJobScheduler(schedulerId, repeat, jobTemplate)
    )
    return job as Job<TData, TResult>
  }

  /**
   * Remove a Job Scheduler by id.
   *
   * @param queueName - Target queue.
   * @param schedulerId - The scheduler identifier to remove.
   * @returns `true` when a scheduler was removed, `false` otherwise.
   */
  async removeJobScheduler(queueName: string, schedulerId: string): Promise<boolean> {
    assertWellFormed(schedulerId, 'schedulerId')
    return this.call('removeJobScheduler', queueName, () =>
      this.queueFor(queueName).removeJobScheduler(schedulerId)
    )
  }

  /**
   * List the Job Schedulers registered on a queue, for inspection or health checks.
   *
   * @param queueName - Target queue.
   * @param start - Page start index (inclusive). Default: 0.
   * @param end - Page end index (inclusive). Default: 50. The window may span at most
   *   `MAX_JOBS_PAGE_SIZE` (1000) entries, and BullMQ's `-1` (everything) is refused.
   * @param asc - Sort ascending by next run time. Default: true.
   * @returns The registered schedulers in the requested page.
   * @throws {QueueException} `INVALID_OPTIONS` when the window is not a bounded range of integers.
   */
  async getJobSchedulers(
    queueName: string,
    start = 0,
    end = 50,
    asc = true
  ): Promise<Awaited<ReturnType<Queue['getJobSchedulers']>>> {
    assertPageWindow('getJobSchedulers', 'schedulers', start, end)
    return this.read('getJobSchedulers', queueName, (queue) =>
      queue.getJobSchedulers(start, end, asc)
    )
  }

  /** Pause a queue, halting the processing of new jobs. */
  async pauseQueue(queueName: string): Promise<void> {
    await this.call('pauseQueue', queueName, () => this.queueFor(queueName).pause())
  }

  /** Resume a previously paused queue. */
  async resumeQueue(queueName: string): Promise<void> {
    await this.call('resumeQueue', queueName, () => this.queueFor(queueName).resume())
  }

  /**
   * Move a failed job back to waiting. The lookup, the state check and the retry run as one call
   * under the per-call deadline, so a caller never retries a job it did not see fail.
   *
   * @returns `retried`; `missing` when there is no such job; `not-failed` when the job is in another
   *   state, including one that left `failed` meanwhile. The job is untouched in the last two cases.
   * @throws {QueueException} `CONNECTION_TIMEOUT`; after the retry started its outcome is unknown.
   */
  async retryJob(queueName: string, jobId: string): Promise<'retried' | 'missing' | 'not-failed'> {
    assertKeyString(jobId, 'jobId')
    if (isReservedJobId(jobId)) return 'missing'
    return this.call('retryJob', queueName, async (live) => {
      const job = await this.queueFor(queueName).getJob(jobId)
      return job === undefined ? 'missing' : retryFailedJob(job, live)
    })
  }

  /**
   * Remove one job that has finished, is waiting or is delayed, leaving its flow children alone.
   * The lookup, the state check and the removal run as one call under the per-call deadline.
   *
   * @returns `removed`; `missing` when there is no such job; `not-removable` when the job is being
   *   processed or waits on children, including one that became so meanwhile (left untouched).
   * @throws {QueueException} `CONNECTION_TIMEOUT`; after the removal started its outcome is unknown.
   */
  async removeJob(
    queueName: string,
    jobId: string
  ): Promise<'removed' | 'missing' | 'not-removable'> {
    assertKeyString(jobId, 'jobId')
    if (isReservedJobId(jobId)) return 'missing'
    return this.call('removeJob', queueName, async (live) => {
      const job = await this.queueFor(queueName).getJob(jobId)
      return job === undefined ? 'missing' : removeSingleJob(job, live)
    })
  }

  /**
   * Remove up to `limit` jobs older than `gracePeriodMs` in a given status. The
   * argument order mirrors BullMQ's `Queue.clean(grace, limit, type?)` exactly;
   * `limit` is required and `0` means no limit. Returns the removed job ids.
   *
   * @param queueName - Target queue.
   * @param gracePeriodMs - Keep jobs younger than this many milliseconds.
   * @param limit - Maximum number of jobs to remove (`0` = no limit).
   * @param status - Status of jobs to clean.
   */
  async cleanQueue(
    queueName: string,
    gracePeriodMs: number,
    limit: number,
    status?: CleanableStatus
  ): Promise<string[]> {
    return this.call('cleanQueue', queueName, () =>
      this.queueFor(queueName).clean(gracePeriodMs, limit, status)
    )
  }

  /**
   * Requeue or discard up to `request.limit` (1 to 10 000) of the oldest failed jobs in one call. A
   * request that is not well-formed is `INVALID_OPTIONS`; a deadline after the first write returns
   * what was done, otherwise `CONNECTION_TIMEOUT`, outcome unknown.
   */
  async bulkFailed(
    queueName: string,
    kind: 'requeue' | 'discard',
    request: BulkRequest
  ): Promise<BulkOutcome> {
    const act = bulkRunner(kind, request)
    return this.call(`${kind}Failed`, queueName, (live, left) =>
      act(this.queueFor(queueName), request, { live, left })
    )
  }

  /** Return a read-only view of the cached queues. */
  getCachedQueues(): ReadonlyMap<string, Queue> {
    return this.#queues
  }

  /**
   * Close every cached queue (swallowing per-queue errors) and clear the cache.
   *
   * Deliberately NOT named `onModuleDestroy`: NestJS invokes lifecycle hooks by
   * method name, so a hook here would run on Nest's own schedule, concurrently
   * with — and possibly before — the bounded drain in `QueueLifecycle`. Closing a
   * queue while its worker is still draining is exactly what the ordered sequence
   * exists to prevent. `QueueLifecycle` is the only caller.
   */
  async closeAll(): Promise<void> {
    for (const queue of this.#queues.values()) {
      try {
        await own(queue.close())
      } catch {
        // A queue that fails to close is dropped from the cache all the same.
      }
    }
    this.#queues.clear()
    this.#warm.clear()
  }
}

/**
 * The codes `enqueueBulk` reports as they are instead of wrapping them in `BULK_ENQUEUE_FAILED`: a
 * refusal of the guard, which runs again in the turn that makes the call, is one of them.
 */
const PASSED_THROUGH: ReadonlySet<string> = new Set([
  QUEUE_ERROR_CODES.CONNECTION_TIMEOUT,
  QUEUE_ERROR_CODES.STORAGE_FULL,
  QUEUE_ERROR_CODES.INVALID_OPTIONS
])

/** The stable code a `QueueException` carries in its response envelope. */
function errorCodeOf(err: QueueException): string {
  return (err.getResponse() as { error: { code: string } }).error.code
}
