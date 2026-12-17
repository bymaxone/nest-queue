/**
 * @fileoverview The one reader of an ISO 8601 instant a caller gives as text. `Date.parse` is lenient:
 * it reads a date and time with no offset in the server's zone and accepts forms that are not ISO,
 * so an instant read with it depends on where the process runs. This reader takes a date, or a date
 * and a time with `Z` or a `±hh:mm` offset, and nothing else.
 * @layer server/utils
 */

/**
 * A date, or a date and a time with its offset: the only forms of an instant that are read. The
 * hour, minute and second are bounded here; the calendar day is checked against a rebuilt date.
 */
const INSTANT =
  /^((?!0000)\d{4}-\d\d-\d\d)(?:T((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?)(?:Z|([+-])([01]\d):([0-5]\d)))?$/u

/** The greatest offset from UTC in use, in minutes. */
const MAX_OFFSET_MINUTES = 14 * 60

/**
 * The ISO 8601 instant of `value` in epoch milliseconds.
 *
 * A date alone is UTC midnight; a time must carry `Z` or `±hh:mm`, so the result never depends on
 * the server's zone. `2026-02-30` is refused, not moved to March.
 *
 * @param value - What the caller gave.
 * @returns The epoch milliseconds, or `undefined` for anything that is not such an instant.
 */
export function readInstant(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const match = INSTANT.exec(value) as [string, string, string?, string?, string?, string?] | null
  if (match === null) return undefined
  const [, date, time = '00:00', sign, hours, minutes] = match
  const wall = Date.parse(`${date}T${time}Z`)
  const offset =
    sign === undefined ? 0 : Number(`${sign}1`) * (Number(hours) * 60 + Number(minutes))
  const isDay = !Number.isNaN(wall) && new Date(wall).toISOString().startsWith(date)
  return isDay && Math.abs(offset) <= MAX_OFFSET_MINUTES ? wall - offset * 60_000 : undefined
}
