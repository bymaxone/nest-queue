/**
 * @fileoverview The two bulk writes an operator makes on a queue's failed set: requeue and discard.
 * Each touches at most `limit` jobs, oldest first, and reports whether more matching jobs remain.
 * A dry run reads the same jobs and sends no write. Once a write has been made, running out of time
 * ends the batch with what was done, never with a failure; only a deadline that passes before the
 * first write is the caller's timeout.
 * @layer server/utils
 */

import type { Queue } from 'bullmq'

import { assertLive, retryFailedJob } from './job-actions'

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
  readonly before?: number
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

/** The failed count after a write, or `fallback` when the read fails or there is no time for it. */
async function countAfter(queue: Queue, clock: BulkClock, fallback: number): Promise<number> {
  if (clock.left() < RESERVE_MS) return fallback
  try {
    return await queue.getFailedCount()
  } catch {
    return fallback
  }
}

/**
 * Move the oldest failed jobs back to waiting, one by one through the same check as a single retry.
 *
 * @param queue - The queue holding the failed jobs.
 * @param request - The limit, the cutoff and whether to write.
 * @param clock - The deadline of the call.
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
    return { affected: batch.length, remaining: before - batch.length, isComplete }
  }
  let affected = 0
  let isCut = false
  for (const job of batch) {
    if (affected > 0 && (!clock.live() || clock.left() < RESERVE_MS)) {
      isCut = true
      break
    }
    if ((await retryFailedJob(job, clock.live)) === 'retried') affected += 1
  }
  const remaining = await countAfter(queue, clock, Math.max(0, before - affected))
  return { affected, remaining, isComplete: isComplete && !isCut }
}

/** Remove up to `limit` failed jobs older than `grace`, in chunks, stopping when time runs short. */
async function cleanChunks(
  queue: Queue,
  grace: number,
  limit: number,
  clock: BulkClock
): Promise<{ done: number; isCut: boolean }> {
  let done = 0
  while (done < limit) {
    if (done === 0) assertLive(clock.live)
    else if (!clock.live() || clock.left() < RESERVE_MS) return { done, isCut: true }
    const asked = Math.min(CLEAN_CHUNK, limit - done)
    const removed = (await queue.clean(grace, asked, 'failed')).length
    done += removed
    if (removed < asked) break
  }
  return { done, isCut: false }
}

/**
 * Remove the oldest failed jobs.
 *
 * @param queue - The queue holding the failed jobs.
 * @param request - The limit, the cutoff and whether to write.
 * @param clock - The deadline of the call.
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
    return { affected, remaining: before - affected, isComplete: found.length <= request.limit }
  }
  const grace = request.before === undefined ? 0 : Math.max(0, Date.now() - request.before)
  const { done: affected, isCut } = await cleanChunks(queue, grace, request.limit, clock)
  const isComplete =
    !isCut && (affected < request.limit || (await matching(queue, 0, request.before)).length === 0)
  const remaining = await countAfter(queue, clock, Math.max(0, before - affected))
  return { affected, remaining, isComplete }
}
