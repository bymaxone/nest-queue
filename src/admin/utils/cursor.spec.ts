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

/** FNV-1a over the UTF-16 units of `text`, written out here so the cursor's own is not its oracle. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (const unit of text) hash = Math.imul(hash ^ unit.charCodeAt(0), 0x01000193) >>> 0
  return hash.toString(16).padStart(8, '0')
}

/** A cursor of `text` that carries the checksum of that same text, so only its content can refuse it. */
function forged(text: string): string {
  return `${Buffer.from(text, 'utf8').toString('base64url')}.${fnv1a(text)}`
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

  it('follows a cursor of a queue whose name looks like the end of a cursor', () => {
    const odd = { ...scope, queue: 'a,7]b' }

    expect(decodeCursor(encodeCursor(odd, 25), odd, 10_000)).toBe(25)
  })

  it('makes the cursor of a known offset, byte for byte', () => {
    expect(encodeCursor(scope, 25)).toBe('WzEsImVtYWlsIiwiZmFpbGVkIiwibmV3ZXN0IiwyNV0.8ce87842')
    expect(encodeCursor(scope, 70).endsWith('.0328eb7c')).toBe(true)
  })

  it('accepts the first offset and a cursor that carries the checksum of its own text', () => {
    expect(decodeCursor(encodeCursor(scope, 0), scope, 10_000)).toBe(0)
    expect(decodeCursor(forged('[1,"email","failed","newest",25]'), scope, 10_000)).toBe(25)
  })

  it.each([
    ['not a string', 12],
    ['empty', ''],
    ['without a checksum', 'abc'],
    ['with a second dot', 'WzEsImVtYWlsIiwiZmFpbGVkIiwibmV3ZXN0IiwyNV0.8ce87842.x'],
    ['of text that is not JSON', forged('not json')],
    ['of JSON that is not an array', forged('{}')],
    ['of an array of the wrong length', forged('[1]')],
    ['with no offset', forged('[1,"email","failed","newest",null]')],
    ['with an offset that is not a number', forged('[1,"email","failed","newest","7"]')],
    ['with a fractional offset', forged('[1,"email","failed","newest",1.5]')],
    ['with a negative offset', forged('[1,"email","failed","newest",-1]')],
    ['with an offset written with a leading zero', forged('[1,"email","failed","newest",025]')],
    ['whose text is not the one issued', forged('[1, "email","failed","newest",25]')],
    ['of another version', forged('[2,"email","failed","newest",25]')],
    ['of another queue, with its own checksum', forged('[1,"sms","failed","newest",25]')],
    ['of another list, with its own checksum', forged('[1,"email","done","newest",25]')],
    ['of another order, with its own checksum', forged('[1,"email","failed","oldest",25]')]
  ])('refuses a cursor %s', (_name, cursor) => {
    expect(refusal(() => decodeCursor(cursor, scope, 10_000))).toStrictEqual({
      code: 'queue.invalid_query',
      reason: 'cursor'
    })
  })

  it('refuses a cursor whose checksum was altered', () => {
    const real = encodeCursor(scope, 25)

    expect(refusal(() => decodeCursor(`${real.slice(0, -1)}0x`, scope, 10_000)).code).toBe(
      'queue.invalid_query'
    )
    expect(refusal(() => decodeCursor(`${real.slice(0, -1)}3`, scope, 10_000)).code).toBe(
      'queue.invalid_query'
    )
  })
})
