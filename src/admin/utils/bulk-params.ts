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

/**
 * A date, or a date and a time with its offset: the only forms of an instant that are read. The
 * hour, minute and second are bounded here; the calendar day is checked against a rebuilt date.
 */
const INSTANT =
  /^((?!0000)\d{4}-\d\d-\d\d)(?:T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?(?:Z|([+-])([01]\d):([0-5]\d)))?$/u

/** The greatest offset from UTC in use, in minutes. */
const MAX_OFFSET_MINUTES = 14 * 60

/**
 * The ISO 8601 instant of `value` in epoch milliseconds, or `INVALID_QUERY`.
 *
 * A date alone is UTC midnight; a time must carry `Z` or `±hh:mm`, so the cutoff never depends on
 * the server's zone. `2026-02-30` is refused, not moved to March.
 */
function readInstant(value: unknown): number {
  const match = typeof value === 'string' ? INSTANT.exec(value) : null
  const [
    ,
    date = '',
    hour = '00',
    minute = '00',
    second = '00',
    fraction = '',
    sign,
    oh = '0',
    om = '0'
  ] = match ?? []
  const wall = Date.parse(`${date}T${hour}:${minute}:${second}.${fraction.padEnd(3, '0')}Z`)
  const offset = (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om))
  if (
    match === null ||
    Number.isNaN(wall) ||
    !sameDay(wall, date) ||
    Math.abs(offset) > MAX_OFFSET_MINUTES
  ) {
    throw invalidQuery('olderThan')
  }
  return wall - offset * 60_000
}

/** Whether the UTC day of `ms` is `date`, as `YYYY-MM-DD`. */
function sameDay(ms: number, date: string): boolean {
  return new Date(ms).toISOString().startsWith(date)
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
