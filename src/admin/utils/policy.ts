/**
 * @fileoverview Reads the retry and retention policy out of BullMQ job options, as the plain
 * shapes the inspection service reports.
 * @layer admin/utils
 */

import type { JobsOptions } from 'bullmq'

import type { QueueAdminDefaultJobPolicy, RetentionPolicy } from '../types/admin.types'

/** What BullMQ accepts for `removeOnComplete` and `removeOnFail`. */
type RetentionInput = JobsOptions['removeOnComplete']

/** A backoff as the options carry it. */
type BackoffInput = JobsOptions['backoff']

/** The `RetentionPolicy` a `removeOnComplete` or `removeOnFail` value stands for. */
export function retentionOf(value: RetentionInput): RetentionPolicy {
  if (value === undefined || value === false) return { kind: 'keep-all' }
  if (value === true) return { kind: 'remove' }
  if (typeof value === 'number') {
    return value > 0
      ? { kind: 'bounded', maxCount: value, maxAgeSeconds: null }
      : { kind: 'remove' }
  }
  const age = 'age' in value ? value.age : null
  return { kind: 'bounded', maxCount: value.count ?? null, maxAgeSeconds: age }
}

/** The delay of a backoff, as `{ type, delayMs, jitter }`, or `null` when there is none. */
export function backoffOf(
  backoff: BackoffInput
): { readonly type: string; readonly delayMs: number; readonly jitter: number | null } | null {
  if (backoff === undefined) return null
  if (typeof backoff === 'number') return { type: 'fixed', delayMs: backoff, jitter: null }
  return { type: backoff.type, delayMs: backoff.delay ?? 0, jitter: backoff.jitter ?? null }
}

/** The policy a job gets from the default job options of the queue it is added to. */
export function defaultPolicyOf(options: JobsOptions): QueueAdminDefaultJobPolicy {
  return {
    attempts: options.attempts ?? 1,
    backoff: backoffOf(options.backoff),
    removeOnComplete: retentionOf(options.removeOnComplete),
    removeOnFail: retentionOf(options.removeOnFail)
  }
}
