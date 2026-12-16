/**
 * @fileoverview Turns a BullMQ scheduler record into the summary the inspection service returns.
 * The template of a scheduler holds the data and options of the jobs it makes, so none of it is read.
 * @layer admin/utils
 */

import type { JobSchedulerJson } from 'bullmq'

import type { SchedulerSummary } from '../types/admin.types'
import { cut } from './text'

/** The last finished run of a scheduler found among the jobs that were looked at. */
export interface LastRun {
  /** Epoch milliseconds the run finished. */
  readonly at: number
  /** How it ended. */
  readonly state: 'completed' | 'failed'
}

/** An ISO 8601 time, or `null` when there is none. */
function isoOrNull(ms: number | undefined): string | null {
  return ms === undefined ? null : new Date(ms).toISOString()
}

/**
 * Summarise a scheduler.
 *
 * @param scheduler - What BullMQ returned.
 * @param last - Its newest finished run among the jobs looked at, or `undefined`.
 * @param maxFieldLength - Most characters of the job name; control characters become spaces.
 * @returns The summary; it holds no template.
 */
export function summarizeScheduler(
  scheduler: JobSchedulerJson,
  last: LastRun | undefined,
  maxFieldLength: number
): SchedulerSummary {
  return {
    id: scheduler.id ?? scheduler.key,
    jobName: cut(scheduler.name, maxFieldLength).text,
    pattern: scheduler.pattern ?? null,
    everyMs: scheduler.every ?? null,
    tz: scheduler.tz ?? null,
    nextRunAt: isoOrNull(scheduler.next),
    lastRunAt: last === undefined ? null : new Date(last.at).toISOString(),
    lastRunState: last?.state ?? null,
    iterationCount: scheduler.iterationCount ?? null,
    limit: scheduler.limit ?? null,
    endsAt: isoOrNull(scheduler.endDate)
  }
}
