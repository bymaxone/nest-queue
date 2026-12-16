/**
 * @fileoverview Unit tests for the validation of list arguments: a bad value is refused and never
 * clamped, and the reason names the parameter without echoing it.
 * @layer admin/utils
 */

import type { QueueException } from '@bymax-one/nest-queue'
import { invalidQuery, readLimit, readOrder, readParam, readState } from './params'

const bounds = { maxPageSize: 100, defaultPageSize: 25 }

/** The code, status and details a rejected call carries. */
function refusal(run: () => unknown): { code: string; status: number; details: unknown } {
  try {
    run()
  } catch (err) {
    const exception = err as QueueException
    const { error } = exception.getResponse() as {
      error: { code: string; details: unknown }
    }
    return { code: error.code, status: exception.getStatus(), details: error.details }
  }
  throw new Error('no refusal')
}

describe('readLimit', () => {
  it('uses the default page size when omitted', () => {
    expect(readLimit(undefined, bounds)).toBe(25)
  })

  it('accepts the bounds of the range', () => {
    expect([readLimit(1, bounds), readLimit(100, bounds)]).toStrictEqual([1, 100])
  })

  it.each([0, -1, 1.5, Number.NaN, '10', null])('refuses %p as an invalid query', (value) => {
    expect(refusal(() => readLimit(value, bounds))).toStrictEqual({
      code: 'queue.invalid_query',
      status: 400,
      details: { reason: 'limit' }
    })
  })

  it('refuses a limit above the ceiling instead of clamping it', () => {
    expect(refusal(() => readLimit(101, bounds))).toStrictEqual({
      code: 'queue.limit_exceeded',
      status: 400,
      details: { limit: 100 }
    })
  })
})

describe('readState', () => {
  it.each(['waiting', 'prioritized', 'waiting-children', 'paused', 'failed'])(
    'accepts %s',
    (state) => {
      expect(readState(state)).toBe(state)
    }
  )

  it.each([undefined, 'wait', 'FAILED', 7, ''])('refuses %p', (state) => {
    expect(refusal(() => readState(state)).details).toStrictEqual({ reason: 'state' })
  })
})

describe('readOrder', () => {
  it('defaults to newest', () => {
    expect(readOrder(undefined)).toBe('newest')
  })

  it.each(['newest', 'oldest'] as const)('accepts %s', (order) => {
    expect(readOrder(order)).toBe(order)
  })

  it('refuses anything else', () => {
    expect(refusal(() => readOrder('random')).details).toStrictEqual({ reason: 'order' })
  })
})

describe('readParam', () => {
  it('reads an own property', () => {
    expect(readParam({ limit: 5 }, 'limit')).toBe(5)
  })

  it('reads nothing from an omitted object', () => {
    expect(readParam(undefined, 'limit')).toBeUndefined()
  })

  it('does not read a value inherited from the prototype', () => {
    expect(readParam(Object.create({ limit: 5 }), 'limit')).toBeUndefined()
  })

  it.each(['text', 5, null])('refuses %p as the parameters', (params) => {
    expect(refusal(() => readParam(params, 'limit')).details).toStrictEqual({ reason: 'params' })
  })
})

describe('invalidQuery', () => {
  it('is a 400 that names the parameter', () => {
    expect(
      refusal(() => {
        throw invalidQuery('jobId')
      })
    ).toStrictEqual({
      code: 'queue.invalid_query',
      status: 400,
      details: { reason: 'jobId' }
    })
  })
})
