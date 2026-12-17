/**
 * @fileoverview Refuses a caller string that is not well-formed UTF-16 before it reaches BullMQ.
 * BullMQ composes Redis keys from queue names, job ids, scheduler ids, deduplication ids and the
 * prefix, and encodes a key as UTF-8, which writes every lone surrogate as U+FFFD. Two strings that
 * differ only in a lone surrogate, or in a lone surrogate and a real U+FFFD, therefore name the
 * same key, and one caller's job, scheduler or deduplication window becomes another's. A
 * well-formed U+FFFD is a different string from a lone surrogate and stays accepted.
 * @layer server/utils
 */

import { HttpStatus } from '@nestjs/common'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'
import { MAX_JOBS_PAGE_SIZE } from '../constants/default-options'
import { QueueException } from '../errors/queue-exception'

/** A surrogate that is not half of a pair: with the `u` flag a valid pair reads as one code point. */
const LONE_SURROGATE = /\p{Surrogate}/u

/**
 * Whether a value is a string holding a lone surrogate. Anything that is not a string is not this
 * function's to judge; the checks that own those values refuse them.
 *
 * @param value - Any value a caller passed where a key part is expected.
 * @returns `true` only for a string with an unpaired surrogate.
 */
export function hasLoneSurrogate(value: unknown): boolean {
  return typeof value === 'string' && LONE_SURROGATE.test(value)
}

/**
 * Refuse a key part holding a lone surrogate, naming the field and never echoing the value.
 *
 * @param value - The string a caller gave, or `undefined` when there is none.
 * @param field - What to call it in the refusal, such as `queueName` or `options.jobId`.
 * @throws {QueueException} `INVALID_OPTIONS` (400) with `{ reason }` for an ill-formed string.
 */
export function assertWellFormed(value: unknown, field: string): void {
  if (hasLoneSurrogate(value)) {
    throw new QueueException(QUEUE_ERROR_CODES.INVALID_OPTIONS, HttpStatus.BAD_REQUEST, {
      reason: `${field} must be well-formed UTF-16`
    })
  }
}

/**
 * Refuse a key part that is not a well-formed string. A direct caller in plain JavaScript can pass
 * anything, and BullMQ would read a number, `null` or an object as the text of a queue name or a
 * job id, so the wrong type is refused here, before any queue is opened.
 *
 * @param value - What the caller gave.
 * @param field - What to call it in the refusal.
 * @throws {QueueException} `INVALID_OPTIONS` (400) with `{ reason }` for a non-string or an
 *   ill-formed string; the value is never echoed.
 */
export function assertKeyString(value: unknown, field: string): void {
  if (typeof value !== 'string') {
    throw new QueueException(QUEUE_ERROR_CODES.INVALID_OPTIONS, HttpStatus.BAD_REQUEST, {
      reason: `${field} must be a string`
    })
  }
  assertWellFormed(value, field)
}

/**
 * Refuse a list of job ids that is not an array of at most `MAX_JOBS_PAGE_SIZE` well-formed strings,
 * so a direct caller cannot send an unbounded batch of reads or a malformed id.
 *
 * @param jobIds - What the caller gave.
 * @returns A dense copy of the list, so the caller works on what was checked: a hole is refused and a
 *   change made to the original afterwards is not seen.
 * @throws {QueueException} `INVALID_OPTIONS` (400) when the list or one of its ids is refused.
 */
export function assertJobIds(jobIds: unknown): readonly string[] {
  const ids: unknown[] = Array.isArray(jobIds) ? [...(jobIds as unknown[])] : []
  if (!Array.isArray(jobIds) || ids.length > MAX_JOBS_PAGE_SIZE) {
    throw new QueueException(QUEUE_ERROR_CODES.INVALID_OPTIONS, HttpStatus.BAD_REQUEST, {
      reason: `jobIds must be an array of at most ${String(MAX_JOBS_PAGE_SIZE)} ids`
    })
  }
  ids.forEach((id, index) => {
    assertKeyString(id, `jobIds[${String(index)}]`)
  })
  return ids as readonly string[]
}
