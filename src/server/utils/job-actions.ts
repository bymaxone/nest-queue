/**
 * @fileoverview The two writes an operator makes on one job: move a failed job back to waiting and
 * remove a job. Each checks the state first and treats a job that left that state while the write
 * was in flight as an answer, not a fault. Both run under the caller's per-call deadline.
 * @layer server/utils
 */

import type { Job } from 'bullmq'

/** The states a job can be removed from. A job being processed holds a lock and waits on children. */
const REMOVABLE_STATES: readonly string[] = ['failed', 'completed', 'delayed', 'waiting']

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
 * @returns `retried`, or `not-failed` when the job is in another state, including one that left
 *   `failed` between the check and the retry.
 */
export async function retryFailedJob(job: Job): Promise<'retried' | 'not-failed'> {
  if ((await job.getState()) !== 'failed') return 'not-failed'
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
 * @returns `removed`, or `not-removable` when the job is being processed or waits on children,
 *   including one that became so between the check and the removal.
 */
export async function removeSingleJob(job: Job): Promise<'removed' | 'not-removable'> {
  if (!REMOVABLE_STATES.includes(await job.getState())) return 'not-removable'
  try {
    await job.remove({ removeChildren: false })
  } catch (err) {
    // A job a worker picked up in the meantime holds a lock and is refused: an answer, not a fault.
    if (await mayStillBe(job, REMOVABLE_STATES)) throw err
    return 'not-removable'
  }
  return 'removed'
}
