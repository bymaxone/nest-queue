/**
 * @fileoverview Unit tests for the opaque list cursor: bound to its queue, list and order, and
 * refused when altered.
 * @layer admin/utils
 */

import type { QueueException } from '@bymax-one/nest-queue'
import { decodeCursor, encodeCursor } from './cursor'

const scope = { queue: 'email', list: 'failed', order: 'newest' }

/** The code and reason a rejected decode carries. */
function refusal(run: () => unknown): { code: string; reason: unknown } {
  try {
    run()
  } catch (err) {
    const { error } = (err as QueueException).getResponse() as {
      error: { code: string; details: { reason: unknown } }
    }
    return { code: error.code, reason: error.details.reason }
  }
  throw new Error('no refusal')
}

/** A cursor of `text` with the checksum of the real cursor for the same text. */
function forged(text: string): string {
  const real = encodeCursor(scope, 25)
  const sum = real.slice(real.indexOf('.') + 1)
  return `${Buffer.from(text, 'utf8').toString('base64url')}.${sum}`
}

describe('cursor', () => {
  it('reads back the offset it was made with', () => {
    expect(decodeCursor(encodeCursor(scope, 25), scope, 10_000)).toBe(25)
  })

  it('accepts the deepest offset and refuses one beyond', () => {
    expect(decodeCursor(encodeCursor(scope, 10_000), scope, 10_000)).toBe(10_000)
    expect(refusal(() => decodeCursor(encodeCursor(scope, 10_001), scope, 10_000)).code).toBe(
      'queue.invalid_query'
    )
  })

  it.each([
    ['another queue', { ...scope, queue: 'sms' }],
    ['another state', { ...scope, list: 'completed' }],
    ['another order', { ...scope, order: 'oldest' }]
  ])('refuses a cursor made for %s', (_name, other) => {
    expect(refusal(() => decodeCursor(encodeCursor(other, 25), scope, 10_000))).toStrictEqual({
      code: 'queue.invalid_query',
      reason: 'cursor'
    })
  })

  it.each([
    ['not a string', 12],
    ['empty', ''],
    ['without a checksum', 'abc'],
    ['with a second dot', 'a.b.c'],
    ['of text that is not JSON', forged('not json')],
    ['of JSON that is not an array', forged('{}')],
    ['of an array of the wrong length', forged('[1]')],
    ['with an offset that is not a number', forged('[1,"email","failed","newest","7"]')],
    ['with a fractional offset', forged('[1,"email","failed","newest",1.5]')],
    ['with a negative offset', forged('[1,"email","failed","newest",-1]')],
    ['whose text is not the one issued', forged('[1, "email","failed","newest",25]')]
  ])('refuses a cursor %s', (_name, cursor) => {
    expect(refusal(() => decodeCursor(cursor, scope, 10_000)).code).toBe('queue.invalid_query')
  })

  it('refuses a cursor whose checksum was altered', () => {
    const real = encodeCursor(scope, 25)

    expect(refusal(() => decodeCursor(`${real.slice(0, -1)}0x`, scope, 10_000)).code).toBe(
      'queue.invalid_query'
    )
  })
})
