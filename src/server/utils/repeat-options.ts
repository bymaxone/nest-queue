/**
 * @fileoverview The repeat options a scheduler upsert reads, and the cron check that runs before Redis.
 * @layer server/utils
 */

import { HttpStatus } from '@nestjs/common'
import { defaultRepeatStrategy, type RepeatOptions } from 'bullmq'
import type { ResolvedQueueOptions } from '../config/resolved-options'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'
import { QueueException } from '../errors/queue-exception'
import type { JobSchedulerRepeatOptions } from '../../shared/types/job-scheduler-options.types'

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
export function assertValidCron(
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
/** The names in {@link REPEAT_OPTION_TABLE}, which a schedule is read by. */
export const REPEAT_OPTION_KEYS: readonly string[] = Object.keys(REPEAT_OPTION_TABLE)
