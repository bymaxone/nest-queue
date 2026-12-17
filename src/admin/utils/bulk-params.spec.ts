/**
 * @fileoverview Unit tests for the parameters of the bulk actions: defaults, bounds and the
 * refusal of every malformed value, each naming its parameter.
 * @layer admin/utils
 */

import type { QueueException } from '@bymax-one/nest-queue'
import { readBulkParams } from './bulk-params'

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

  it('accepts an instant of exactly 64 characters', () => {
    const value = '2026-01-01'.padEnd(64, ' ')

    expect(readBulkParams({ olderThan: value }, 500, NOW, 'olderThan').before).toBe(
      Date.parse(value)
    )
  })

  it('ignores the cutoff the other action takes', () => {
    expect(readBulkParams({ olderThanMs: 'x' }, 500, NOW, 'olderThan').before).toBeUndefined()
  })

  it.each([
    ['olderThan', 'olderThan', 5],
    ['olderThan', 'olderThan', 'not a date'],
    ['olderThan', 'olderThan', '2026-01-01'.padEnd(65, ' ')],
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
