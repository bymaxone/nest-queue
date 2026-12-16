/**
 * @fileoverview Validates the arguments of a list call. A bad value is refused with a reason that
 * names the parameter and never echoes the value; nothing is clamped.
 * @layer admin/utils
 */

import { HttpStatus } from '@nestjs/common'
import { QUEUE_ERROR_CODES, QueueException } from '@bymax-one/nest-queue'

import type { QueueAdminJobState, QueueAdminOrder } from '../types/admin.types'

/** The states `listJobs` accepts. */
export const LIST_STATES: readonly QueueAdminJobState[] = [
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'waiting-children',
  'completed',
  'failed',
  'paused'
]

/** The bounds a page is validated against. */
export interface PageBounds {
  /** The ceiling of `limit`. */
  readonly maxPageSize: number
  /** The page size when `limit` is omitted. */
  readonly defaultPageSize: number
}

/** Refuse a query, naming the parameter. */
export function invalidQuery(parameter: string): QueueException {
  return new QueueException(QUEUE_ERROR_CODES.INVALID_QUERY, HttpStatus.BAD_REQUEST, {
    reason: parameter
  })
}

/** Read a value of the caller's, which may be absent. */
export function readParam(params: unknown, key: string): unknown {
  if (params === undefined) return undefined
  if (typeof params !== 'object' || params === null) throw invalidQuery('params')
  return Object.hasOwn(params, key) ? (params as Record<string, unknown>)[key] : undefined
}

/**
 * The page size of a request.
 *
 * @throws {QueueException} `INVALID_QUERY` (400) when `limit` is not a whole number of at least 1;
 *   `LIMIT_EXCEEDED` (400) when it is above `maxPageSize`.
 */
export function readLimit(value: unknown, bounds: PageBounds): number {
  if (value === undefined) return bounds.defaultPageSize
  if (!Number.isInteger(value)) throw invalidQuery('limit')
  const limit = value as number
  if (limit < 1) throw invalidQuery('limit')
  if (limit > bounds.maxPageSize) {
    throw new QueueException(QUEUE_ERROR_CODES.LIMIT_EXCEEDED, HttpStatus.BAD_REQUEST, {
      limit: bounds.maxPageSize
    })
  }
  return limit
}

/** The state of a `listJobs` request. */
export function readState(value: unknown): QueueAdminJobState {
  const found = LIST_STATES.find((state) => state === value)
  if (found === undefined) throw invalidQuery('state')
  return found
}

/** The order of a `listJobs` request; `newest` when omitted. */
export function readOrder(value: unknown): QueueAdminOrder {
  if (value === undefined) return 'newest'
  if (value !== 'newest' && value !== 'oldest') throw invalidQuery('order')
  return value
}
