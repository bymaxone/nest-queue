/**
 * @fileoverview Turns a BullMQ job into the summary and the detail the inspection service returns.
 * Only metadata leaves here: the payload is described by its size and the names of its keys, and
 * neither the options, the return value nor the logs of a job are ever read into a result.
 * @layer admin/utils
 */

import type { Job } from 'bullmq'

import { MAX_KEY_NAME_LENGTH } from '../constants/admin-defaults'
import type {
  JobDetail,
  JobPayloadDescription,
  JobSummary,
  QueueAdminJobState
} from '../types/admin.types'
import { backoffOf } from './policy'
import { cut } from './text'

/** The bounds a job is projected with. */
export interface ProjectionLimits {
  /** Most characters of `failedReason`, of a job name and of one stack line. */
  readonly maxFieldLength: number
  /** Most lines of one stack trace. */
  readonly maxStackFrames: number
  /** Most stack traces. */
  readonly maxStackTraces: number
  /** Most payload key names. */
  readonly maxPayloadKeys: number
  /** The key prefix, to read a parent's queue name out of its key. */
  readonly prefix: string
}

/** The states a job can be reported in. */
const STATES: ReadonlySet<string> = new Set([
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
  'completed',
  'failed',
  'paused'
])

/** BullMQ's name for a state, or `unknown` when it is none the inspection service names. */
export function stateOf(raw: string): QueueAdminJobState | 'unknown' {
  return STATES.has(raw) ? (raw as QueueAdminJobState) : 'unknown'
}

/** An ISO 8601 time, or `null` when the value is not a finite number. */
function isoOrNull(ms: number | undefined): string | null {
  return Number.isFinite(ms) ? new Date(Number(ms)).toISOString() : null
}

/**
 * Summarise a job.
 *
 * @param job - The BullMQ job.
 * @param state - The state it was listed or read in.
 * @param limits - The bounds of the fields.
 * @returns The summary; it holds no payload, options, return value or log.
 */
export function summarize(
  job: Job,
  state: QueueAdminJobState | 'unknown',
  limits: ProjectionLimits
): JobSummary {
  const reason =
    typeof job.failedReason === 'string' ? cut(job.failedReason, limits.maxFieldLength) : null
  const priority = job.opts.priority ?? 0
  return {
    id: String(job.id),
    name: cut(job.name, limits.maxFieldLength).text,
    state,
    attemptsMade: job.attemptsMade,
    attemptsMax: job.opts.attempts ?? 1,
    createdAt: new Date(job.timestamp).toISOString(),
    processedAt: isoOrNull(job.processedOn),
    finishedAt: isoOrNull(job.finishedOn),
    failedReason: reason === null || reason.text === '' ? null : reason.text,
    isFailedReasonTruncated: reason?.isTruncated ?? false,
    priority: priority > 0 ? priority : null,
    schedulerId: typeof job.repeatJobKey === 'string' ? job.repeatJobKey : null
  }
}

/** The latest instant, in epoch milliseconds, a `Date` can hold. */
const MAX_DATE_MS = 8.64e15

/**
 * The summary with the time a delayed job is due. A job whose time is unknown stays as it was,
 * and so does one whose time no `Date` can hold: a producer may ask for any delay, and writing
 * it down must not fail the page that lists the job.
 *
 * @param summary - The summary of the job.
 * @param runAt - Epoch milliseconds the job is due, when known.
 */
export function withRunAt<T extends JobSummary>(summary: T, runAt: number | undefined): T {
  const due = runAt ?? Number.NaN
  // A comparison with `NaN` is false, so an unknown or non-numeric time falls out here too.
  return due >= -MAX_DATE_MS && due <= MAX_DATE_MS
    ? { ...summary, delayUntil: new Date(due).toISOString() }
    : summary
}

/** `JSON.stringify`, typed for what it returns when the value has no JSON form. */
const serialize: (value: unknown) => string | undefined = JSON.stringify

/** The JSON text of a value, or `null` when it has none or cannot be written. */
function serialised(data: unknown): string | null {
  try {
    return serialize(data) ?? null
  } catch {
    return null
  }
}

/** Describe a payload by its size and key names; `null` when it cannot be measured. */
export function describePayload(data: unknown, maxKeys: number): JobPayloadDescription | null {
  const text = serialised(data)
  if (text === null) return null
  const isObject = typeof data === 'object' && data !== null && !Array.isArray(data)
  const names = isObject ? Object.keys(data) : []
  return {
    sizeBytes: Buffer.byteLength(text),
    keyNames: names.slice(0, maxKeys).map((name) => cut(name, MAX_KEY_NAME_LENGTH).text),
    isKeyListTruncated: names.length > maxKeys
  }
}

/** The stack traces of a job, newest first, within the bounds. */
export function boundStacks(
  traces: readonly string[] | null | undefined,
  limits: ProjectionLimits
): { readonly traces: readonly (readonly string[])[]; readonly isTruncated: boolean } {
  const all = (traces ?? []).slice().reverse()
  let isTruncated = all.length > limits.maxStackTraces
  const kept = all.slice(0, limits.maxStackTraces).map((trace) => {
    const lines = trace.split('\n')
    if (lines.length > limits.maxStackFrames) isTruncated = true
    return lines.slice(0, limits.maxStackFrames).map((line) => {
      const cutLine = cut(line, limits.maxFieldLength)
      if (cutLine.isTruncated) isTruncated = true
      return cutLine.text
    })
  })
  return { traces: kept, isTruncated }
}

/** The parent of a flow job, with the queue name read out of the parent's key. */
function parentOf(job: Job, prefix: string): JobDetail['parent'] {
  if (job.parent?.id === undefined) return null
  const lead = `${prefix}:`
  const key = job.parent.queueKey
  return { queueName: key.startsWith(lead) ? key.slice(lead.length) : key, id: job.parent.id }
}

/**
 * Describe a job in full, without its payload.
 *
 * @param job - The BullMQ job.
 * @param state - The state BullMQ reports for it.
 * @param limits - The bounds of the fields.
 * @returns The detail.
 */
export function detail(
  job: Job,
  state: QueueAdminJobState | 'unknown',
  limits: ProjectionLimits
): JobDetail {
  const stacks = boundStacks(job.stacktrace, limits)
  const backoff = backoffOf(job.opts.backoff)
  return {
    ...summarize(job, state, limits),
    stackTraces: stacks.traces,
    isStackTruncated: stacks.isTruncated,
    progress: typeof job.progress === 'number' ? job.progress : null,
    parent: parentOf(job, limits.prefix),
    backoff: backoff === null ? null : { type: backoff.type, delayMs: backoff.delayMs },
    payload: describePayload(job.data, limits.maxPayloadKeys)
  }
}
