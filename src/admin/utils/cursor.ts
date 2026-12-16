/**
 * @fileoverview The opaque cursor of a list: where the next page starts, bound to the queue, the
 * list and the order it was issued for, and carrying a checksum so a cursor edited by hand or made
 * for another list is refused rather than followed. It is a guard against mistakes, not a secret.
 * @layer admin/utils
 */

import { HttpStatus } from '@nestjs/common'
import { QUEUE_ERROR_CODES, QueueException } from '@bymax-one/nest-queue'

/** What a cursor is bound to. */
export interface CursorScope {
  /** The queue name. */
  readonly queue: string
  /** The list: a job state, or `schedulers`. */
  readonly list: string
  /** The order of the list. */
  readonly order: string
}

/** FNV-1a over the text, as eight hex digits. */
function checksum(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** The text a cursor's checksum covers. */
function body(scope: CursorScope, offset: number): string {
  return JSON.stringify([1, scope.queue, scope.list, scope.order, offset])
}

/** The refusal for every cursor that cannot be followed; it never says which check failed. */
function refused(): QueueException {
  return new QueueException(QUEUE_ERROR_CODES.INVALID_QUERY, HttpStatus.BAD_REQUEST, {
    reason: 'cursor'
  })
}

/**
 * Make the cursor of the page that starts at `offset`.
 *
 * @param scope - The queue, list and order the cursor is for.
 * @param offset - Where the next page starts.
 * @returns An opaque string.
 */
export function encodeCursor(scope: CursorScope, offset: number): string {
  const text = body(scope, offset)
  return `${Buffer.from(text, 'utf8').toString('base64url')}.${checksum(text)}`
}

/** The offset a cursor's text ends with: digits, with no sign, no fraction and no leading zero. */
const OFFSET_AT_END = /,(0|[1-9]\d*)\]$/

/** The offset of a cursor's text when it is the one issued for `scope` and is within `maxOffset`. */
function offsetOf(text: string, scope: CursorScope, maxOffset: number): number | undefined {
  const offset = Number(OFFSET_AT_END.exec(text)?.[1])
  return offset <= maxOffset && text === body(scope, offset) ? offset : undefined
}

/**
 * Read the offset a cursor stands for.
 *
 * @param cursor - What the caller sent.
 * @param scope - The queue, list and order the page is asked for.
 * @param maxOffset - The deepest offset a cursor may reach.
 * @returns The offset.
 * @throws {QueueException} `INVALID_QUERY` (400) when the cursor was not issued for this queue,
 *   list and order, was altered, or reaches past `maxOffset`.
 */
export function decodeCursor(cursor: unknown, scope: CursorScope, maxOffset: number): number {
  if (typeof cursor !== 'string') throw refused()
  const parts = cursor.split('.')
  const text = Buffer.from(String(parts[0]), 'base64url').toString('utf8')
  const offset = offsetOf(text, scope, maxOffset)
  if (parts.length !== 2 || offset === undefined || parts[1] !== checksum(text)) throw refused()
  return offset
}
