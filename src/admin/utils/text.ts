/**
 * @fileoverview Cuts a text a job carries to a bound and takes the control characters out of it, so
 * that a value the job's code chose cannot fill a log line or a page.
 * @layer admin/utils
 */

/** C0 and C1 control characters, which a terminal or a log line would act on. */
const CONTROL = /\p{Cc}/gu

/** A text after the cut, and whether anything was cut. */
export interface Cut {
  /** At most `max` characters, control characters replaced by a space. */
  readonly text: string
  /** Whether the input was longer than `max`. */
  readonly isTruncated: boolean
}

/** Whether `code` is the first half of a surrogate pair. */
function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

/**
 * Cut `text` to `max` characters without splitting a surrogate pair, and replace each control
 * character with a space.
 *
 * @param text - The text.
 * @param max - The most characters kept.
 * @returns The cut text and whether it was cut.
 * @example
 * cut('boom\nat x', 4) // { text: 'boom', isTruncated: true }
 */
export function cut(text: string, max: number): Cut {
  const isTruncated = text.length > max
  let kept = text.slice(0, max)
  if (isTruncated && kept !== '' && isHighSurrogate(kept.charCodeAt(kept.length - 1))) {
    kept = kept.slice(0, -1)
  }
  return { text: kept.replace(CONTROL, ' '), isTruncated }
}
