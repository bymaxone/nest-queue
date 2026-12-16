/**
 * @fileoverview The job options BullMQ builds a Redis key from, named once. A job's own options and
 * the module's default job options are merged by BullMQ into every job, so both are walked over
 * this one list: a path added here is refused in both places, and a path missing here is missing
 * from both rather than from one.
 * @layer server/utils
 */

import { assertWellFormed } from './assert-well-formed'

/** The paths, inside a job's options, of the strings BullMQ builds a key from. */
export const KEY_MATERIAL_OPTION_PATHS = [
  ['jobId'],
  ['repeatJobKey'],
  ['parent', 'id'],
  ['parent', 'queue'],
  ['deduplication', 'id']
] as const satisfies readonly (readonly string[])[]

/** The value at `path` inside `options`, or `undefined` when a step on the way is not an object. */
function valueAt(options: unknown, path: readonly string[]): unknown {
  let current = options
  for (const step of path) {
    if (typeof current !== 'object' || current === null) return undefined
    current = (current as Readonly<Record<string, unknown>>)[step]
  }
  return current
}

/**
 * Refuse a lone surrogate in any string of a job's options that BullMQ builds a key from.
 *
 * @param options - Job options, or the module's default job options; `undefined` has none.
 * @param prefix - What to call the options in a refusal, such as `options` or `defaultJobOptions`.
 * @throws {QueueException} `INVALID_OPTIONS` (400) naming `prefix.path`, never the value.
 */
export function assertKeyMaterialWellFormed(options: unknown, prefix: string): void {
  for (const path of KEY_MATERIAL_OPTION_PATHS) {
    assertWellFormed(valueAt(options, path), `${prefix}.${path.join('.')}`)
  }
}
