/**
 * @fileoverview The two writes an operator makes on one job: move a failed job back to waiting and
 * remove a job. Each checks the state first and treats a job that left that state while the write
 * was in flight as an answer, not a fault. Both run under the caller's per-call deadline.
 * @layer server/utils
 */

import type { Job } from 'bullmq'

/** The states a job can be removed from; a prioritized job is a waiting one. A job being processed holds a lock and waits on children. */
const REMOVABLE_STATES: readonly string[] = [
  'failed',
  'completed',
  'delayed',
  'waiting',
  'prioritized'
]

/**
 * Refuse to start a write for a caller that was already told it timed out. Called in the turn that
 * starts the write, with no await between the two, so the deadline cannot pass in between. The
 * rejection is absorbed with the rest of the late work and nothing reads it.
 */
export function assertLive(live: () => boolean): void {
  if (!live()) throw new Error()
}

/**
 * Whether `job` may still be in one of `states`. A read that fails answers `true`, so the caller
 * rethrows the failure it was handling instead of this one.
 */
async function mayStillBe(job: Job, states: readonly string[]): Promise<boolean> {
  try {
    return states.includes(await job.getState())
  } catch {
    return true
  }
}

/**
 * Move `job` from `failed` back to waiting.
 *
 * @param job - The job as read.
 * @param live - Reports whether the caller is still waiting; the write does not start once it is not.
 * @returns `retried`; `missing` when BullMQ no longer knows the job; `not-failed` when the job is in
 *   another state, including one that left `failed` between the check and the retry.
 */
export async function retryFailedJob(
  job: Job,
  live: () => boolean
): Promise<'retried' | 'missing' | 'not-failed'> {
  const state = await job.getState()
  if (state === 'unknown') return 'missing'
  if (state !== 'failed') return 'not-failed'
  assertLive(live)
  try {
    await job.retry('failed')
  } catch (err) {
    // A job that moved on between the check and the retry is an answer, not a fault.
    if (!(await mayStillBe(job, ['failed']))) return 'not-failed'
    throw err
  }
  return 'retried'
}

/**
 * Remove `job`, leaving its flow children alone.
 *
 * @param job - The job as read.
 * @param live - Reports whether the caller is still waiting; the write does not start once it is not.
 * @returns `removed`; `missing` when BullMQ no longer knows the job; `not-removable` when the job is being processed or waits on children,
 *   including one that became so between the check and the removal.
 */
export async function removeSingleJob(
  job: Job,
  live: () => boolean
): Promise<'removed' | 'missing' | 'not-removable'> {
  const state = await job.getState()
  if (state === 'unknown') return 'missing'
  if (!REMOVABLE_STATES.includes(state)) return 'not-removable'
  assertLive(live)
  try {
    await job.remove({ removeChildren: false })
  } catch (err) {
    // A job a worker picked up in the meantime holds a lock and is refused: an answer, not a fault.
    if (await mayStillBe(job, REMOVABLE_STATES)) throw err
    return 'not-removable'
  }
  return 'removed'
}
