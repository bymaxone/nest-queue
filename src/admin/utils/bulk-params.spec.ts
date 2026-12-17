/**
 * @fileoverview Unit tests for the parameters of the bulk actions: defaults, bounds and the
 * refusal of every malformed value, each naming its parameter.
 * @layer admin/utils
 */

import type { QueueException } from '@bymax-one/nest-queue'
import { readBulkParams, requestedDryRun } from './bulk-params'

/** The parameter a refusal names, or its code when it names none. */
function refusal(run: () => unknown): { code: string; reason: unknown } {
  try {
    run()
  } catch (err) {
    const { error } = (err as QueueException).getResponse() as {
      error: { code: string; details?: { reason?: unknown } }
    }
    return { code: error.code, reason: error.details?.reason }
  }
  throw new Error('no refusal')
}

const NOW = 1_000_000

describe('readBulkParams', () => {
  it('defaults to the ceiling, no cutoff and a real run', () => {
    expect(readBulkParams(undefined, 500, NOW, 'olderThan')).toStrictEqual({
      limit: 500,
      before: undefined,
      isDryRun: false
    })
  })

  it('reads the ISO instant of olderThan', () => {
    const result = readBulkParams(
      { limit: 7, olderThan: '2026-01-01T00:00:00.000Z', isDryRun: true },
      500,
      NOW,
      'olderThan'
    )

    expect(result).toStrictEqual({
      limit: 7,
      before: Date.parse('2026-01-01T00:00:00.000Z'),
      isDryRun: true
    })
  })

  it('reads olderThanMs as an age against now', () => {
    expect(readBulkParams({ olderThanMs: 1000 }, 500, NOW, 'olderThanMs').before).toBe(NOW - 1000)
    expect(readBulkParams({ olderThanMs: 0 }, 500, NOW, 'olderThanMs').before).toBe(NOW)
  })

  it.each([
    ['a date alone is UTC midnight', '2026-12-17', '2026-12-17T00:00:00.000Z'],
    ['a time in UTC', '2026-12-17T10:00:00Z', '2026-12-17T10:00:00.000Z'],
    ['minutes without seconds', '2026-12-17T10:30Z', '2026-12-17T10:30:00.000Z'],
    ['one fraction digit is tenths', '2026-12-17T10:00:00.5Z', '2026-12-17T10:00:00.500Z'],
    ['three fraction digits', '2026-12-17T10:00:00.123Z', '2026-12-17T10:00:00.123Z'],
    ['a positive offset', '2026-12-17T10:00:00+03:00', '2026-12-17T07:00:00.000Z'],
    ['a negative offset', '2026-12-17T10:00:00-03:30', '2026-12-17T13:30:00.000Z'],
    ['the greatest positive offset', '2026-12-17T10:00:00+14:00', '2026-12-16T20:00:00.000Z'],
    ['the greatest negative offset', '2026-12-17T10:00:00-14:00', '2026-12-18T00:00:00.000Z'],
    ['the last minute of a day', '2026-12-17T23:59:59.999Z', '2026-12-17T23:59:59.999Z'],
    ['a leap day', '2028-02-29', '2028-02-29T00:00:00.000Z']
  ])('reads %s', (_name, value, iso) => {
    expect(readBulkParams({ olderThan: value }, 500, NOW, 'olderThan').before).toBe(Date.parse(iso))
  })

  it.each([
    ['a day that does not exist', '2026-02-30T00:00:00.000Z'],
    ['a day that does not exist, as a date', '2026-02-31'],
    ['a leap day in a common year', '2027-02-29'],
    ['a month that does not exist', '2026-13-01'],
    ['month zero', '2026-00-10'],
    ['day zero', '2026-12-00'],
    ['year zero', '0000-01-01'],
    ['an hour of 24', '2026-12-17T24:00:00Z'],
    ['a minute of 60', '2026-12-17T10:60:00Z'],
    ['a second of 60', '2026-12-17T10:00:60Z'],
    ['a time without an offset', '2026-12-17T10:00:00'],
    ['a time with an offset and no colon', '2026-12-17T10:00:00+0300'],
    ['an offset beyond 14 hours', '2026-12-17T10:00:00+14:01'],
    ['an offset of 15 hours', '2026-12-17T10:00:00-15:00'],
    ['an offset minute of 60', '2026-12-17T10:00:00+01:60'],
    ['four fraction digits', '2026-12-17T10:00:00.1234Z'],
    ['an empty fraction', '2026-12-17T10:00:00.Z'],
    ['a lower-case separator', '2026-12-17t10:00:00Z'],
    ['a space as the separator', '2026-12-17 10:00:00Z'],
    ['a month-first date', '12/17/2026'],
    ['a written date', 'Dec 17 2026'],
    ['a year alone', '2026'],
    ['a padded date', ' 2026-12-17 '],
    ['a date with a trailing newline', '2026-12-17\n'],
    ['text before the date', 'on 2026-12-17'],
    ['text before the time', 'x2026-12-17T10:00:00Z'],
    ['text after the offset', '2026-12-17T10:00:00Zx'],
    ['an empty string', ''],
    ['text', 'not a date'],
    ['a very long value', '2026-01-01'.padEnd(65, ' ')]
  ])('refuses %s', (_name, value) => {
    expect(
      refusal(() => readBulkParams({ olderThan: value }, 500, NOW, 'olderThan'))
    ).toStrictEqual({
      code: 'queue.invalid_query',
      reason: 'olderThan'
    })
  })

  it.each([
    ['a number', 5],
    ['an array holding a date', ['2026-12-17']],
    ['an object', { toString: (): string => '2026-12-17' }]
  ])('refuses %s', (_name, value) => {
    expect(
      refusal(() => readBulkParams({ olderThan: value }, 500, NOW, 'olderThan'))
    ).toStrictEqual({
      code: 'queue.invalid_query',
      reason: 'olderThan'
    })
  })

  it('ignores the cutoff the other action takes', () => {
    expect(readBulkParams({ olderThanMs: 'x' }, 500, NOW, 'olderThan').before).toBeUndefined()
  })

  it.each([
    ['olderThan', 'olderThan', 5],
    ['olderThanMs', 'olderThanMs', '5'],
    ['olderThanMs', 'olderThanMs', -1],
    ['olderThanMs', 'olderThanMs', 1.5],
    ['olderThan', 'isDryRun', 'yes'],
    ['olderThan', 'limit', 0],
    ['olderThan', 'limit', 1.5]
  ] as const)('refuses a bad value for %s: %s = %p', (action, key, value) => {
    expect(refusal(() => readBulkParams({ [key]: value }, 500, NOW, action))).toMatchObject({
      code: 'queue.invalid_query',
      reason: key
    })
  })

  it('refuses a limit above the ceiling without clamping it', () => {
    expect(refusal(() => readBulkParams({ limit: 501 }, 500, NOW, 'olderThan')).code).toBe(
      'queue.limit_exceeded'
    )
  })
})

describe('requestedDryRun', () => {
  it('is true only for an own isDryRun of true', () => {
    expect(requestedDryRun({ isDryRun: true })).toBe(true)
    expect(requestedDryRun({ isDryRun: false })).toBe(false)
    expect(requestedDryRun({})).toBe(false)
  })

  it.each([
    ['truthy text', { isDryRun: 'true' }],
    ['one', { isDryRun: 1 }]
  ])('is false for %s, which the parameters would refuse', (_name, params) => {
    expect(requestedDryRun(params)).toBe(false)
  })

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['text', 'isDryRun'],
    ['an inherited flag', Object.create({ isDryRun: true })]
  ])('is false for %s', (_name, params) => {
    expect(requestedDryRun(params)).toBe(false)
  })

  it('is false for a flag that cannot be read, and never throws', () => {
    const params = {
      get isDryRun(): boolean {
        throw new Error('host getter')
      }
    }

    expect(requestedDryRun(params)).toBe(false)
  })
})
