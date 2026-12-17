/**
 * @fileoverview The parameters of the two bulk actions, read from what the caller sent: the limit,
 * the cutoff and the dry-run flag, each refused with `INVALID_QUERY` naming the parameter.
 * @layer admin/utils
 */

import { invalidQuery, readLimit, readParam } from './params'

/** The parameters of a bulk action, validated. */
export interface BulkParams {
  /** The most jobs to touch. */
  readonly limit: number
  /** The cutoff as an epoch time in milliseconds, when the caller gave one. */
  readonly before: number | undefined
  /** Whether nothing is to be written. */
  readonly isDryRun: boolean
}

/** The ISO 8601 instant of `value` in epoch milliseconds, or `INVALID_QUERY`. */
function readInstant(value: unknown): number {
  if (typeof value !== 'string' || value.length > 64) throw invalidQuery('olderThan')
  const instant = Date.parse(value)
  if (Number.isNaN(instant)) throw invalidQuery('olderThan')
  return instant
}

/** The age in milliseconds of `value`, or `INVALID_QUERY`. */
function readAge(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw invalidQuery('olderThanMs')
  return value as number
}

/**
 * Read the parameters of a bulk action.
 *
 * @param params - What the caller sent.
 * @param maxBulkSize - The ceiling of `limit`, which is also its default.
 * @param now - The current epoch time in milliseconds, against which `olderThanMs` is read.
 * @param cutoff - Which cutoff parameter the action takes: `olderThan` or `olderThanMs`.
 * @throws {QueueException} `INVALID_QUERY` (400) for a malformed parameter; `LIMIT_EXCEEDED` (400)
 *   when `limit` is above `maxBulkSize`.
 */
export function readBulkParams(
  params: unknown,
  maxBulkSize: number,
  now: number,
  cutoff: 'olderThan' | 'olderThanMs'
): BulkParams {
  const limit = readLimit(readParam(params, 'limit'), {
    maxPageSize: maxBulkSize,
    defaultPageSize: maxBulkSize
  })
  const dry = readParam(params, 'isDryRun')
  if (dry !== undefined && typeof dry !== 'boolean') throw invalidQuery('isDryRun')
  const raw = readParam(params, cutoff)
  let before: number | undefined
  if (raw !== undefined) before = cutoff === 'olderThan' ? readInstant(raw) : now - readAge(raw)
  return { limit, before, isDryRun: dry === true }
}
