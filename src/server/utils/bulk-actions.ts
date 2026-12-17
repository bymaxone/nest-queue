/**
 * @fileoverview The two bulk writes an operator makes on a queue's failed set: requeue and discard.
 * Each touches at most `limit` jobs, oldest first, and reports whether more matching jobs remain.
 * A dry run reads the same jobs and sends no write. Once a write has been made, running out of time
 * ends the batch with what was done, never with a failure; only a deadline that passes before the
 * first write is the caller's timeout.
 * @layer server/utils
 */

import { HttpStatus } from '@nestjs/common'
import type { Queue } from 'bullmq'

import { MAX_BULK_FAILED_LIMIT } from '../constants/default-options'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'
import { QueueException } from '../errors/queue-exception'
import { assertLive, retryFailedJob } from './job-actions'
import { withDeadline } from './with-deadline'

/** What a bulk write needs to know about the call that runs it. */
export interface BulkClock {
  /** Whether the caller is still waiting. */
  readonly live: () => boolean
  /** Milliseconds left before the caller is told it timed out. */
  readonly left: () => number
}

/** What a bulk write is asked to do. */
export interface BulkRequest {
  /** The most jobs to touch. */
  readonly limit: number
  /** Only jobs that finished at or before this epoch time in milliseconds. */
  readonly before?: number | undefined
  /** Read and count, write nothing. */
  readonly isDryRun: boolean
}

/** What a bulk write did. */
export interface BulkOutcome {
  /** Jobs written, or that a real run would write. */
  readonly affected: number
  /** Failed jobs left after the write, or that would be left. */
  readonly remaining: number
  /** Whether no matching job was left behind by the limit or the deadline. */
  readonly isComplete: boolean
  /**
   * Whether every write the call started is known to have finished. `false` when the deadline ended
   * while a later write was still in flight: that write may have applied, so `affected` counts only
   * the writes known to have finished (a lower bound) and `remaining` is an upper bound. The part
   * left unknown is one job for a requeue and at most one chunk of 500 for a discard.
   */
  readonly isOutcomeKnown: boolean
}

/** Time kept back for the read that follows the last write, and so the margin of one more write. */
const RESERVE_MS = 20

/** The most jobs one `clean` call is asked to remove, so the deadline is checked between calls. */
const CLEAN_CHUNK = 500

/** The oldest failed jobs that match `before`, at most `limit + 1` of them. */
async function matching(
  queue: Queue,
  limit: number,
  before: number | undefined
): Promise<Awaited<ReturnType<Queue['getJobs']>>> {
  const jobs = await queue.getJobs('failed', 0, limit, true)
  const end = jobs.findIndex(
    (job) => before !== undefined && (job.finishedOn === undefined || job.finishedOn > before)
  )
  return end === -1 ? jobs : jobs.slice(0, end)
}

/** Marks a step that did not answer within the time the call has left, so it may still apply. */
const TIMED_OUT = Symbol('timed out')

/** Marks a step that was never started because no time was left, so it changed nothing. */
const NOT_STARTED = Symbol('not started')

/** How a step after the first write was ended by the bound. */
type Cut = typeof TIMED_OUT | typeof NOT_STARTED

/** The answer of `work`, or {@link TIMED_OUT} when it takes longer than `ms`. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  const slow = new Error()
  try {
    return await withDeadline(work, ms, () => slow)
  } catch (err) {
    if (err === slow) return TIMED_OUT
    throw err
  }
}

/**
 * Run one step that follows a write, inside the time the call has left minus a margin.
 *
 * Every step after the first write goes through here, so none can outlast the call and lose what
 * the writes already did. The step is not started when no time is left. The step is handed a
 * liveness that turns false the moment its bound ends, so a step that is still running then
 * cannot start a write once the result has been returned.
 */
async function bounded<T>(
  clock: BulkClock,
  start: (live: () => boolean) => Promise<T>
): Promise<T | typeof TIMED_OUT | typeof NOT_STARTED> {
  const budget = clock.live() ? clock.left() - RESERVE_MS : 0
  if (budget <= 0) return NOT_STARTED
  const step = { isOpen: true }
  try {
    return await within(
      start(() => step.isOpen && clock.live()),
      budget
    )
  } finally {
    step.isOpen = false
  }
}

/** The failed count after a write, or `fallback` when the read fails or is too slow for the time left. */
async function countAfter(queue: Queue, clock: BulkClock, fallback: number): Promise<number> {
  try {
    const count = await bounded(clock, () => queue.getFailedCount())
    return count === TIMED_OUT || count === NOT_STARTED ? fallback : count
  } catch {
    return fallback
  }
}

/** Retry the batch in order; after the first write, a step that cannot finish in time ends it. */
async function retryBatch(
  batch: Awaited<ReturnType<Queue['getJobs']>>,
  clock: BulkClock
): Promise<{ affected: number; cut?: Cut }> {
  let affected = 0
  for (const job of batch) {
    const start = (live: () => boolean): ReturnType<typeof retryFailedJob> =>
      retryFailedJob(job, live)
    const result = affected > 0 ? await bounded(clock, start) : await start(clock.live)
    if (result === TIMED_OUT || result === NOT_STARTED) return { affected, cut: result }
    if (result === 'retried') affected += 1
  }
  return { affected }
}

/**
 * Move the oldest failed jobs back to waiting, one by one through the same check as a single retry.
 *
 * @param queue - The queue holding the failed jobs.
 * @param request - The limit, the cutoff and whether to write.
 * @param clock - The deadline of the call; a deadline before the first write has resolved rejects
 *   with a timeout, and the outcome of a write still in flight then is unknown.
 * @returns What was retried and what is left.
 */
export async function requeueFailedJobs(
  queue: Queue,
  request: BulkRequest,
  clock: BulkClock
): Promise<BulkOutcome> {
  const before = await queue.getFailedCount()
  const found = await matching(queue, request.limit, request.before)
  const batch = found.slice(0, request.limit)
  const isComplete = found.length <= request.limit
  if (request.isDryRun) {
    return {
      affected: batch.length,
      remaining: Math.max(0, before - batch.length),
      isComplete,
      isOutcomeKnown: true
    }
  }
  const { affected, cut } = await retryBatch(batch, clock)
  const remaining = await countAfter(queue, clock, Math.max(0, before - affected))
  return {
    affected,
    remaining,
    isComplete: isComplete && cut === undefined,
    isOutcomeKnown: cut !== TIMED_OUT
  }
}

/**
 * Remove up to `limit` failed jobs that finished at or before `before`, in chunks, stopping when
 * time runs short.
 *
 * `clean` reads its argument as an age and subtracts it from the clock when it is called, so the
 * age is worked out again for every chunk, in the same turn that calls it, with no await between.
 * The cutoff each chunk applies is then `before`, give or take the clock ticking between those two
 * reads; an age worked out once would move the cutoff forward by the time the earlier chunks took.
 */
async function cleanChunks(
  queue: Queue,
  before: number | undefined,
  limit: number,
  clock: BulkClock
): Promise<{ done: number; cut?: Cut }> {
  let done = 0
  while (done < limit) {
    const asked = Math.min(CLEAN_CHUNK, limit - done)
    const start = (): Promise<string[]> =>
      queue.clean(before === undefined ? 0 : Math.max(0, Date.now() - before), asked, 'failed')
    if (done === 0) assertLive(clock.live)
    const ids = done === 0 ? await start() : await bounded(clock, start)
    if (ids === TIMED_OUT || ids === NOT_STARTED) return { done, cut: ids }
    done += ids.length
    if (ids.length < asked) break
  }
  return { done }
}

/** Whether no failed job matches the cutoff any more; a read that fails or is too slow says no. */
async function noneLeft(queue: Queue, clock: BulkClock, request: BulkRequest): Promise<boolean> {
  try {
    const none = await bounded(
      clock,
      async () => (await matching(queue, 0, request.before)).length === 0
    )
    return none === true
  } catch {
    return false
  }
}

/**
 * Remove the oldest failed jobs.
 *
 * @param queue - The queue holding the failed jobs.
 * @param request - The limit, the cutoff and whether to write.
 * @param clock - The deadline of the call; a deadline before the first write has resolved rejects
 *   with a timeout, and the outcome of a write still in flight then is unknown.
 * @returns What was removed and what is left.
 */
export async function discardFailedJobs(
  queue: Queue,
  request: BulkRequest,
  clock: BulkClock
): Promise<BulkOutcome> {
  const before = await queue.getFailedCount()
  if (request.isDryRun) {
    const found = await matching(queue, request.limit, request.before)
    const affected = Math.min(found.length, request.limit)
    return {
      affected,
      remaining: Math.max(0, before - affected),
      isComplete: found.length <= request.limit,
      isOutcomeKnown: true
    }
  }
  const { done: affected, cut } = await cleanChunks(queue, request.before, request.limit, clock)
  const isComplete =
    cut === undefined && (affected < request.limit || (await noneLeft(queue, clock, request)))
  const remaining = await countAfter(queue, clock, Math.max(0, before - affected))
  return { affected, remaining, isComplete, isOutcomeKnown: cut !== TIMED_OUT }
}

/** Refuse a bulk request with `INVALID_OPTIONS`, naming the field and never echoing its value. */
function refuse(reason: string): never {
  throw new QueueException(QUEUE_ERROR_CODES.INVALID_OPTIONS, HttpStatus.BAD_REQUEST, { reason })
}

/**
 * The write a bulk request asks for, once the request is known to be well-formed. A direct caller in
 * plain JavaScript can pass anything, and each wrong value would act: a `limit` of `-1` reads to the
 * end of the set, an unknown `kind` discards, a `before` that is not a number matches every job, and
 * a missing `isDryRun` writes. All are refused here, before any queue is opened or read.
 *
 * @param kind - `requeue` or `discard`.
 * @param request - A whole number `limit` from 1 to `MAX_BULK_FAILED_LIMIT`, an optional finite
 *   `before`, and a boolean `isDryRun`.
 * @returns The function that runs the write on a frozen copy of what was checked, so a request that
 * changes afterwards, or a getter that answers differently the second time, cannot change it.
 * @throws {QueueException} `INVALID_OPTIONS` (400) for anything else.
 */
export function bulkRunner(
  kind: unknown,
  request: unknown
): (queue: Queue, clock: BulkClock) => Promise<BulkOutcome> {
  const { limit, before, isDryRun } = (
    typeof request === 'object' && request !== null ? request : {}
  ) as Record<string, unknown>
  if (kind !== 'requeue' && kind !== 'discard') refuse('kind must be requeue or discard')
  if (
    !Number.isInteger(limit) ||
    (limit as number) < 1 ||
    (limit as number) > MAX_BULK_FAILED_LIMIT
  ) {
    refuse(`limit must be a whole number from 1 to ${String(MAX_BULK_FAILED_LIMIT)}`)
  }
  if (before !== undefined && !Number.isFinite(before)) {
    refuse('before must be a finite number of milliseconds')
  }
  if (typeof isDryRun !== 'boolean') refuse('isDryRun must be a boolean')
  const snapshot: BulkRequest = Object.freeze({
    limit: limit as number,
    isDryRun,
    before: before as number | undefined
  })
  const run = kind === 'requeue' ? requeueFailedJobs : discardFailedJobs
  return (queue, clock) => run(queue, snapshot, clock)
}
