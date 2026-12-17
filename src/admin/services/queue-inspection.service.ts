/**
 * @fileoverview Read-only inspection of the queues a host declared: counts, pause state, jobs,
 * schedulers and the settings of this surface. It reads only through `QueueService`, so every read
 * runs under the library's own deadline and error mapping, and it opens a queue only after the name
 * was matched against the frozen declaration, so a name from a request can never create one. A job's
 * content is described, never returned. The service has no authorization of its own: whoever can
 * call it can read every declared queue.
 * @layer admin/services
 */

import { HttpStatus, Inject, Injectable } from '@nestjs/common'
import type { Job, JobSchedulerJson } from 'bullmq'
import {
  ConnectionResolver,
  QUEUE_ERROR_CODES,
  QueueException,
  QueueService,
  WorkerRegistry
} from '@bymax-one/nest-queue'
import { BYMAX_QUEUE_RESOLVED_OPTIONS } from '@bymax-one/nest-queue'

import { hasLoneSurrogate } from '../../server/utils/assert-well-formed'
import { startWait, joinAll } from '../../server/utils/bounded-wait'
import { BYMAX_QUEUE_ADMIN_OPTIONS } from '../bymax-queue-admin.constants'
import {
  MAX_JOB_ID_LENGTH,
  MAX_OFFSET,
  QUEUE_READ_CONCURRENCY,
  SCHEDULER_SCAN_WINDOW
} from '../constants/admin-defaults'
import type {
  ResolvedAdminDeclaration,
  ResolvedAdminOptions
} from '../interfaces/admin-module-options.interface'
import type {
  JobDetail,
  JobSummary,
  ListJobsParams,
  ListSchedulersParams,
  QueueAdminConfig,
  QueueAdminJobState,
  QueueAdminPage,
  QueueOverview,
  SchedulerSummary
} from '../types/admin.types'
import { bounded, stepOf, type Step } from '../utils/bounded'
import { callTimeout } from '../utils/call-timeout'
import { decodeCursor, encodeCursor } from '../utils/cursor'
import { invalidQuery, readLimit, readOrder, readParam, readState } from '../utils/params'
import { defaultPolicyOf } from '../utils/policy'
import { detail, stateOf, summarize, withRunAt, type ProjectionLimits } from '../utils/project-job'
import { summarizeScheduler, type LastRun } from '../utils/project-scheduler'

/** The part of the module's resolved options this service reads. */
interface ModuleOptionsView {
  readonly prefix: string
  readonly flows: { readonly enabled: boolean }
  readonly metrics: { readonly enabled: boolean }
  readonly enqueueTimeoutMs: number
}

/** What `QueueService.getJobs` takes as a status; BullMQ also accepts the other job states. */
type ListedStatus = Parameters<QueueService['getJobs']>[1]

/** Read-only inspection of the declared queues. */
@Injectable()
export class QueueInspectionService {
  readonly #declared: ReadonlyMap<string, ResolvedAdminDeclaration>
  readonly #timeoutMs: number
  readonly #limits: ProjectionLimits

  constructor(
    @Inject(BYMAX_QUEUE_ADMIN_OPTIONS) private readonly options: ResolvedAdminOptions,
    @Inject(QueueService) private readonly queues: QueueService,
    @Inject(WorkerRegistry) private readonly workers: WorkerRegistry,
    @Inject(ConnectionResolver) private readonly connection: ConnectionResolver,
    @Inject(BYMAX_QUEUE_RESOLVED_OPTIONS) private readonly module: ModuleOptionsView
  ) {
    this.#declared = new Map(options.queues.map((queue) => [queue.name, queue]))
    this.#timeoutMs = callTimeout(options.timeoutMs, module.enqueueTimeoutMs)
    this.#limits = {
      maxFieldLength: options.maxFieldLength,
      maxStackFrames: options.maxStackFrames,
      maxStackTraces: options.maxStackTraces,
      maxPayloadKeys: options.maxPayloadKeys,
      prefix: module.prefix
    }
  }

  /**
   * The settings of this surface: every bound, the declared queues and the module facts an operator
   * needs. Synchronous, reads no Redis, and holds no connection detail or secret.
   *
   * @returns The settings.
   * @example
   * const { maxPageSize } = inspection.describeConfig()
   */
  describeConfig(): QueueAdminConfig {
    const { options } = this
    return {
      prefix: this.module.prefix,
      connectionMode: this.connection.getMode(),
      isFlowsEnabled: this.module.flows.enabled,
      isMetricsEnabled: this.module.metrics.enabled,
      maxPageSize: options.maxPageSize,
      defaultPageSize: options.defaultPageSize,
      maxOffset: MAX_OFFSET,
      maxFieldLength: options.maxFieldLength,
      maxStackFrames: options.maxStackFrames,
      maxStackTraces: options.maxStackTraces,
      timeoutMs: this.#timeoutMs,
      isAuditConfigured: options.audit !== undefined,
      maxPayloadKeys: options.maxPayloadKeys,
      queues: options.queues.map(({ name, label, isActionable }) => ({ name, label, isActionable }))
    }
  }

  /**
   * Every declared queue, read a few at a time under one overall deadline. A queue that cannot be
   * read, or that the deadline cut off, is reported as `unavailable` with `null` counts; the call
   * itself does not fail for it.
   *
   * @returns One overview per declared queue, in declaration order.
   */
  async listQueues(): Promise<readonly QueueOverview[]> {
    const declared = [...this.#declared.values()]
    const slots: (QueueOverview | undefined)[] = declared.map(() => undefined)
    const pending = declared.entries()
    let isExpired = false
    // Stryker disable next-line StringLiteral: the refusal is swallowed by the catch below, so its text is never observed
    const step = stepOf('listQueues', () => isExpired)
    const lane = async (): Promise<void> => {
      for (const [index, queue] of pending) {
        slots[index] = await this.#overview(queue, step).catch(() => undefined)
      }
    }
    const lanes = Array.from({ length: Math.min(QUEUE_READ_CONCURRENCY, declared.length) }, lane)
    const wait = startWait(joinAll(lanes), this.#timeoutMs)
    try {
      await wait.result
    } finally {
      wait.release()
      isExpired = true
    }
    return declared.map((queue, index) => slots[index] ?? this.#unavailableOverview(queue))
  }

  /**
   * One declared queue.
   *
   * @param queueName - A declared queue name.
   * @returns The overview.
   * @throws {QueueException} `QUEUE_NOT_FOUND` (404) when the name was not declared; the library's
   *   `CONNECTION_TIMEOUT` (503) when Redis does not answer.
   */
  async getQueue(queueName: string): Promise<QueueOverview> {
    const queue = this.#declaration(queueName)
    return bounded('getQueue', this.#timeoutMs, async (step) => this.#overview(queue, step))
  }

  /**
   * One page of the jobs of a queue in one state. The page never holds a payload.
   *
   * @param queueName - A declared queue name.
   * @param params - The state, and optionally `limit`, `cursor` and `order`.
   * @returns The page and the cursor of the next one, or `null` at the end.
   * @throws {QueueException} `QUEUE_NOT_FOUND` (404); `INVALID_QUERY` (400) for a bad state, order,
   *   limit or a cursor that was not issued for this queue, state and order; `LIMIT_EXCEEDED`
   *   (400) above `maxPageSize`.
   */
  async listJobs(queueName: string, params: ListJobsParams): Promise<QueueAdminPage<JobSummary>> {
    const queue = this.#declaration(queueName)
    const state = readState(readParam(params, 'state'))
    const limit = readLimit(readParam(params, 'limit'), this.options)
    const order = readOrder(readParam(params, 'order'))
    const scope = { queue: queue.name, list: state, order }
    const cursor = readParam(params, 'cursor')
    const offset = cursor === undefined ? 0 : decodeCursor(cursor, scope, MAX_OFFSET)
    return bounded('listJobs', this.#timeoutMs, async (step) => {
      const total = (await step(() => this.queues.getJobCounts(queue.name)))[state]
      const items = await this.#readWindow(step, queue.name, state, { offset, limit, order, total })
      const end = offset + limit
      const hasNext = end < total && end <= MAX_OFFSET
      return { items, nextCursor: hasNext ? encodeCursor(scope, end) : null }
    })
  }

  /**
   * One job, with its payload described and never returned.
   *
   * @param queueName - A declared queue name.
   * @param jobId - The job id.
   * @returns The detail.
   * @throws {QueueException} `QUEUE_NOT_FOUND` (404); `JOB_NOT_FOUND` (404); `INVALID_QUERY` (400)
   *   for an id that is not a non-empty, well-formed string of at most 255 characters.
   */
  async getJob(queueName: string, jobId: string): Promise<JobDetail> {
    const queue = this.#declaration(queueName)
    if (
      typeof jobId !== 'string' ||
      jobId === '' ||
      jobId.length > MAX_JOB_ID_LENGTH ||
      hasLoneSurrogate(jobId)
    ) {
      throw invalidQuery('jobId')
    }
    return bounded('getJob', this.#timeoutMs, async (step) => {
      const job = await step(() => this.queues.getJob(queue.name, jobId))
      if (job === null) {
        throw new QueueException(QUEUE_ERROR_CODES.JOB_NOT_FOUND, HttpStatus.NOT_FOUND, {
          queueName: queue.name
        })
      }
      const raw = await step(() => job.getState())
      if (raw === 'unknown') {
        throw new QueueException(QUEUE_ERROR_CODES.JOB_NOT_FOUND, HttpStatus.NOT_FOUND, {
          queueName: queue.name
        })
      }
      const state = stateOf(raw)
      const read = detail(job, state, this.#limits)
      if (state !== 'delayed') return read
      const due = await step(() => this.queues.getDelayedRunAt(queue.name, [read.id]))
      return withRunAt(read, due.get(read.id))
    })
  }

  /**
   * One page of the Job Schedulers of a queue, soonest run first. A scheduler's template is never
   * read. `lastRunAt` comes from the newest finished jobs the read looked at, so it is bounded by
   * that window and by how long finished jobs are kept. A full page may be followed by an empty one.
   *
   * @param queueName - A declared queue name.
   * @param params - Optionally `limit` and `cursor`.
   * @returns The page and the cursor of the next one, or `null` at the end.
   * @throws {QueueException} As for {@link QueueInspectionService.listJobs}.
   */
  async listSchedulers(
    queueName: string,
    params?: ListSchedulersParams
  ): Promise<QueueAdminPage<SchedulerSummary>> {
    const queue = this.#declaration(queueName)
    const limit = readLimit(readParam(params, 'limit'), this.options)
    const scope = { queue: queue.name, list: 'schedulers', order: 'soonest' }
    const cursor = readParam(params, 'cursor')
    const offset = cursor === undefined ? 0 : decodeCursor(cursor, scope, MAX_OFFSET)
    return bounded('listSchedulers', this.#timeoutMs, async (step) => {
      const found = await step(() =>
        this.queues.getJobSchedulers(queue.name, offset, offset + limit - 1, true)
      )
      const last = await this.#lastRuns(step, queue.name, found)
      const end = offset + limit
      const hasNext = found.length === limit && end <= MAX_OFFSET
      return {
        items: found.map((scheduler) =>
          summarizeScheduler(
            scheduler,
            last.get(scheduler.id ?? scheduler.key),
            this.#limits.maxFieldLength
          )
        ),
        nextCursor: hasNext ? encodeCursor(scope, end) : null
      }
    })
  }

  /** The declaration of `queueName`, or a 404 that creates nothing. */
  #declaration(queueName: string): ResolvedAdminDeclaration {
    const found = this.#declared.get(queueName)
    if (found === undefined) {
      throw new QueueException(QUEUE_ERROR_CODES.QUEUE_NOT_FOUND, HttpStatus.NOT_FOUND)
    }
    return found
  }

  /**
   * The overview of a queue that could be read, with the workers this process runs for it. When
   * the overall deadline passes after the counts answered, the step refuses the second read: it is
   * never started, and the call is answered as unavailable by whoever awaits this.
   */
  async #overview(queue: ResolvedAdminDeclaration, step: Step): Promise<QueueOverview> {
    const counts = await step(() => this.queues.getJobCounts(queue.name))
    const isPaused = await step(() => this.queues.isPaused(queue.name))
    const worker = this.workers.getAll().get(queue.name)
    const held = this.queues.getCachedQueues().get(queue.name)
    return {
      name: queue.name,
      label: queue.label,
      isActionable: queue.isActionable,
      counts,
      isPaused,
      status: 'ok',
      localWorkers:
        worker === undefined
          ? []
          : [{ concurrency: worker.opts.concurrency ?? 1, isRunning: worker.isRunning() }],
      defaultJobPolicy: held === undefined ? null : defaultPolicyOf(held.defaultJobOptions),
      collectedAt: new Date().toISOString()
    }
  }

  /** The overview of a queue that could not be read. */
  #unavailableOverview(queue: ResolvedAdminDeclaration): QueueOverview {
    return {
      name: queue.name,
      label: queue.label,
      isActionable: queue.isActionable,
      counts: null,
      isPaused: null,
      status: 'unavailable',
      localWorkers: [],
      defaultJobPolicy: null,
      collectedAt: new Date().toISOString()
    }
  }

  /** Read one window of a state, newest first or oldest first, and project it. */
  async #readWindow(
    step: Step,
    queueName: string,
    state: QueueAdminJobState,
    page: { offset: number; limit: number; order: 'newest' | 'oldest'; total: number }
  ): Promise<JobSummary[]> {
    const { offset, limit, order, total } = page
    if (offset >= total) return []
    const last = order === 'newest' ? Math.min(offset + limit, total) - 1 : total - 1 - offset
    const first = order === 'newest' ? offset : Math.max(0, last - limit + 1)
    const jobs = await step(() =>
      this.queues.getJobs(queueName, state as ListedStatus, first, last)
    )
    const ordered = order === 'newest' ? jobs : jobs.slice().reverse()
    const items = ordered.map((job) => summarize(job as Job, state, this.#limits))
    if (state !== 'delayed') return items
    const due = await step(() =>
      this.queues.getDelayedRunAt(
        queueName,
        items.map((item) => item.id)
      )
    )
    return items.map((item) => withRunAt(item, due.get(item.id)))
  }

  /** The newest finished run of each scheduler among the latest completed and failed jobs. */
  async #lastRuns(
    step: Step,
    queueName: string,
    found: readonly JobSchedulerJson[]
  ): Promise<Map<string | undefined, LastRun>> {
    const last = new Map<string | undefined, LastRun>()
    if (found.length === 0) return last
    for (const state of ['completed', 'failed'] as const) {
      const jobs = await step(() =>
        this.queues.getJobs(queueName, state, 0, SCHEDULER_SCAN_WINDOW - 1)
      )
      for (const job of jobs) {
        const at = job.finishedOn ?? -1
        const id = (job as Job).repeatJobKey
        if ((last.get(id)?.at ?? -1) < at) last.set(id, { at, state })
      }
    }
    return last
  }
}
