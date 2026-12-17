/**
 * @fileoverview Structural validation for Job Scheduler repeat options. Cron
 * patterns are NOT parsed here: cron syntax is delegated to BullMQ's bundled
 * parser at registration time, so the library ships no hand-rolled cron regex
 * (incorrect for 6-field patterns and a ReDoS risk) and adds no cron-parser
 * dependency.
 * @layer server/utils
 */

import { HttpStatus } from '@nestjs/common'
import type { JobSchedulerRepeatOptions } from '../../shared/types/job-scheduler-options.types'
import { readInstant } from './read-instant'
import { QueueException } from '../errors/queue-exception'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'

/**
 * Raise the standardized invalid-repeat-options error.
 *
 * @param reason - Human-readable, secret-free explanation of the failure.
 */
function invalid(reason: string): never {
  throw new QueueException(QUEUE_ERROR_CODES.INVALID_REPEAT_OPTIONS, HttpStatus.BAD_REQUEST, {
    reason
  })
}

/**
 * Normalize an epoch-ms-or-ISO date to epoch milliseconds, reading text only as a strict ISO 8601
 * instant so the answer never depends on the server's zone.
 *
 * @param date - Epoch milliseconds or an ISO-8601 string.
 * @returns The epoch milliseconds, or `undefined` for anything else, including a non-finite number.
 */
function toEpochMs(date: unknown): number | undefined {
  if (typeof date === 'number') return Number.isFinite(date) ? date : undefined
  return readInstant(date)
}

/**
 * Validate a Job Scheduler schedule before delegating to BullMQ. Enforces the
 * structural rules — exactly one of `pattern` | `every`, a positive integer
 * `every`, and a future `endDate`. Cron syntax itself is validated by BullMQ
 * (which uses `cron-parser` internally) when the scheduler is upserted, so this
 * function never inspects the cron string directly.
 *
 * @param repeat - The schedule to validate.
 * @throws {QueueException} `INVALID_REPEAT_OPTIONS` (400) when the shape is invalid.
 */
export function validateJobSchedulerOptions(repeat: JobSchedulerRepeatOptions): void {
  // The union already forbids this for a TypeScript caller. Two callers escape it:
  // plain JavaScript, and a payload that arrived as `unknown` and was cast. Without
  // the guard the `in` operator below throws a TypeError, which escapes the
  // documented error catalog entirely.
  const shape: unknown = repeat
  if (shape === null || typeof shape !== 'object' || Array.isArray(shape)) {
    invalid('repeat must be an object declaring either pattern or every')
  }
  const hasPattern = 'pattern' in repeat
  const hasEvery = 'every' in repeat
  if (hasPattern === hasEvery) {
    invalid('exactly one of pattern | every is required')
  }
  if ('pattern' in repeat && (typeof repeat.pattern !== 'string' || repeat.pattern.trim() === '')) {
    invalid('pattern must be a non-empty string')
  }
  if ('every' in repeat && (!Number.isInteger(repeat.every) || repeat.every <= 0)) {
    invalid('every must be a positive integer')
  }
  if (repeat.endDate !== undefined) {
    const endMs = toEpochMs(repeat.endDate)
    if (endMs === undefined || endMs <= Date.now()) {
      invalid('endDate must be in the future')
    }
  }
}
