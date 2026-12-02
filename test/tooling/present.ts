/**
 * @fileoverview The one way a spec narrows a value that its types allow to be missing: it throws
 * where the spec expected the value, instead of asserting non-null and failing later on a read.
 * @layer test
 */

/**
 * Returns `value`, or throws when it is `undefined` or `null`.
 *
 * @param value - What the spec expects to be there.
 * @returns The same value, narrowed.
 * @throws When the value is missing.
 * @example
 * const first = present(items[0])
 */
export function present<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error('expected a value, got a missing one')
  return value
}
