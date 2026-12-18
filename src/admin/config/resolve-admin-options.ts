/**
 * @fileoverview Validates the administration options at wiring and freezes them, so a malformed
 * declaration fails the boot rather than the first request.
 * @layer admin/config
 */

import { HttpStatus } from '@nestjs/common'
import { QUEUE_ERROR_CODES, QueueException } from '@bymax-one/nest-queue'

import {
  DEFAULT_MAX_BULK_SIZE,
  DEFAULT_MAX_FIELD_LENGTH,
  DEFAULT_MAX_PAGE_SIZE,
  DEFAULT_MAX_PAYLOAD_KEYS,
  DEFAULT_MAX_STACK_FRAMES,
  DEFAULT_MAX_STACK_TRACES,
  DEFAULT_PAGE_SIZE,
  MAX_BULK_SIZE_CEILING,
  MAX_FIELD_LENGTH_CEILING,
  MAX_PAGE_SIZE_CEILING,
  MAX_PAYLOAD_KEYS_CEILING,
  MAX_STACK_FRAMES_CEILING,
  MAX_STACK_TRACES_CEILING,
  MAX_TIMEOUT_MS
} from '../constants/admin-defaults'
import type {
  BymaxQueueAdminModuleOptions,
  ResolvedAdminDeclaration,
  ResolvedAdminOptions
} from '../interfaces/admin-module-options.interface'
import type { IQueueAdminAuditSink } from '../types/admin.types'

/** A surrogate that is not half of a pair: with the `u` flag a valid pair reads as one code point. */
const LONE_SURROGATE = /\p{Surrogate}/u

/** The keys the options may hold. */
const OPTION_KEYS: ReadonlySet<string> = new Set([
  'queues',
  'maxPayloadKeys',
  'maxPageSize',
  'defaultPageSize',
  'maxBulkSize',
  'maxFieldLength',
  'maxStackFrames',
  'maxStackTraces',
  'timeoutMs',
  'audit',
  'isGlobal'
])

/** The keys a declaration may hold. */
const DECLARATION_KEYS: ReadonlySet<string> = new Set(['name', 'label', 'isActionable'])

/** Refuse the wiring, naming what is wrong and never echoing a value. */
function refuse(reason: string): never {
  throw new QueueException(QUEUE_ERROR_CODES.INVALID_OPTIONS, HttpStatus.INTERNAL_SERVER_ERROR, {
    reason: `BymaxQueueAdminModule: ${reason}`
  })
}

/**
 * Read the `isGlobal` flag of a registration: absent means `false`, and anything that is not a
 * boolean is refused rather than coerced.
 *
 * @param value - What the host gave.
 * @returns The flag.
 * @throws {QueueException} `INVALID_OPTIONS` (500) when the value is neither absent nor a boolean.
 */
export function readGlobalFlag(value: unknown): boolean {
  if (value === undefined) return false
  if (typeof value !== 'boolean') refuse('isGlobal must be a boolean')
  return value
}

/** Whether `value` is an ordinary object: not `null`, not an array. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Refuse a key of `value` that is not in `allowed`, so a typo is not read as "use the default". */
function assertKnownKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  at: string
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) refuse(`${at} holds an unknown key`)
  }
}

/** The value of an own property, so that nothing planted on `Object.prototype` is read as an option. */
function ownValue(source: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(source, key) ? source[key] : undefined
}

/** Read a whole number in `[min, max]`, or `undefined` when the option is absent. */
function readBounded(
  options: Record<string, unknown>,
  key: string,
  bounds: { readonly min: number; readonly max: number }
): number | undefined {
  const value = ownValue(options, key)
  if (value === undefined) return undefined
  const number = Number.isInteger(value) ? (value as number) : Number.NaN
  if (!(number >= bounds.min && number <= bounds.max)) {
    refuse(`${key} must be a whole number from ${String(bounds.min)} to ${String(bounds.max)}`)
  }
  return number
}

/** A text that holds something other than whitespace and no lone surrogate. */
function isUsableText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && !LONE_SURROGATE.test(value)
}

/** Validate one declaration and copy it. */
function readDeclaration(entry: unknown, index: number): ResolvedAdminDeclaration {
  const at = `queues[${String(index)}]`
  if (!isRecord(entry)) return refuse(`${at} must be an object`)
  assertKnownKeys(entry, DECLARATION_KEYS, at)
  const name = ownValue(entry, 'name')
  const label = ownValue(entry, 'label')
  if (!isUsableText(name)) return refuse(`${at}.name must be a non-empty, well-formed string`)
  if (!isUsableText(label)) return refuse(`${at}.label must be a non-empty, well-formed string`)
  const declared = ownValue(entry, 'isActionable')
  const isActionable = declared === undefined ? false : declared
  if (typeof isActionable !== 'boolean') return refuse(`${at}.isActionable must be a boolean`)
  return Object.freeze({ name, label, isActionable })
}

/** Validate the declared queues: a non-empty array, names unique. */
function readQueues(value: unknown): readonly ResolvedAdminDeclaration[] {
  if (!Array.isArray(value)) refuse('queues must be a non-empty array')
  // Read the length once and every index below it: `map` skips a hole, `Array.from` follows
  // the list's own iterator, and a length read per step could grow while the walk runs.
  const list = value as unknown[]
  const { length } = list
  if (length === 0) refuse('queues must be a non-empty array')
  const queues: ResolvedAdminDeclaration[] = []
  for (let index = 0; index < length; index += 1) queues.push(readDeclaration(list[index], index))
  if (new Set(queues.map((queue) => queue.name)).size !== queues.length) {
    refuse('queues must not declare a name twice')
  }
  return Object.freeze(queues)
}

/** Whether a value is an object carrying a `record` function. */
function isAuditSink(value: unknown): value is IQueueAdminAuditSink {
  return isRecord(value) && typeof value.record === 'function'
}

/** The host's audit sink, or `undefined` when none was given. */
function readAudit(value: unknown): IQueueAdminAuditSink | undefined {
  if (value === undefined) return undefined
  if (!isAuditSink(value)) refuse('audit must be an object with a record function')
  return value
}

/**
 * Validate the options and return them with every default applied, frozen.
 *
 * @param options - What the host gave.
 * @returns The resolved options.
 * @throws {QueueException} `INVALID_OPTIONS` (500) when the declaration or a bound is malformed.
 * @example
 * const resolved = resolveAdminOptions({ queues: [{ name: 'email', label: 'E-mail' }] })
 */
export function resolveAdminOptions(options: BymaxQueueAdminModuleOptions): ResolvedAdminOptions {
  if (!isRecord(options)) return refuse('options must be an object')
  assertKnownKeys(options, OPTION_KEYS, 'options')
  const raw: Record<string, unknown> = options
  const maxPageSize =
    readBounded(raw, 'maxPageSize', { min: 1, max: MAX_PAGE_SIZE_CEILING }) ?? DEFAULT_MAX_PAGE_SIZE
  const defaultPageSize =
    readBounded(raw, 'defaultPageSize', { min: 1, max: maxPageSize }) ??
    Math.min(DEFAULT_PAGE_SIZE, maxPageSize)
  const isGlobal = readGlobalFlag(ownValue(raw, 'isGlobal'))
  return Object.freeze({
    queues: readQueues(ownValue(raw, 'queues')),
    maxPayloadKeys:
      readBounded(raw, 'maxPayloadKeys', { min: 0, max: MAX_PAYLOAD_KEYS_CEILING }) ??
      DEFAULT_MAX_PAYLOAD_KEYS,
    maxPageSize,
    defaultPageSize,
    maxBulkSize:
      readBounded(raw, 'maxBulkSize', { min: 1, max: MAX_BULK_SIZE_CEILING }) ??
      DEFAULT_MAX_BULK_SIZE,
    maxFieldLength:
      readBounded(raw, 'maxFieldLength', { min: 1, max: MAX_FIELD_LENGTH_CEILING }) ??
      DEFAULT_MAX_FIELD_LENGTH,
    maxStackFrames:
      readBounded(raw, 'maxStackFrames', { min: 1, max: MAX_STACK_FRAMES_CEILING }) ??
      DEFAULT_MAX_STACK_FRAMES,
    maxStackTraces:
      readBounded(raw, 'maxStackTraces', { min: 0, max: MAX_STACK_TRACES_CEILING }) ??
      DEFAULT_MAX_STACK_TRACES,
    timeoutMs: readBounded(raw, 'timeoutMs', { min: 1, max: MAX_TIMEOUT_MS }),
    audit: readAudit(ownValue(raw, 'audit')),
    isGlobal
  })
}
