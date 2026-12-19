/**
 * @fileoverview Unit tests for the two ioredis timers a host can set in `connection.options`:
 * ioredis arms a timer with each, so a value Node would not honour ends the connect or every
 * command after one millisecond.
 * @layer server/config
 */

import { validateOptions } from './validate-options'
import type { BymaxQueueModuleOptions } from '../interfaces/queue-module-options.interface'
import type { QueueException } from '../errors/queue-exception'

/** The reason carried by the INVALID_OPTIONS exception `validateOptions` throws, or undefined. */
function reasonOf(opts: BymaxQueueModuleOptions): string | undefined {
  try {
    validateOptions(opts)
  } catch (err) {
    const { error } = (err as QueueException).getResponse() as {
      error: { details: { reason: string } }
    }
    return error.details.reason
  }
  return undefined
}

const MAX = 2_147_483_647
const RANGE = `a whole number from 1 to ${String(MAX)}`
const BAD = [MAX + 1, Number.NaN, 0, -1, 0.5, Number.POSITIVE_INFINITY]

describe('validateOptions — the ioredis timers of connection.options', () => {
  const BAD0 = BAD.filter((value) => value !== 0)

  describe('connectTimeout, where ioredis arms no timer for 0', () => {
    it.each(BAD0)('refuses %s and names the field', (bad) => {
      const opts = { connection: { options: { host: 'redis.internal', connectTimeout: bad } } }
      expect(reasonOf(opts)).toBe(`connection.options.connectTimeout must be ${RANGE}`)
    })

    it.each([0, 1, MAX])('accepts %s', (ok) => {
      const opts = { connection: { options: { host: 'redis.internal', connectTimeout: ok } } }
      expect(reasonOf(opts)).toBeUndefined()
    })
  })

  describe('commandTimeout, where ioredis arms a timer that fires at once for 0', () => {
    it.each(BAD)('refuses %s and names the field', (bad) => {
      const opts = { connection: { options: { host: 'redis.internal', commandTimeout: bad } } }
      expect(reasonOf(opts)).toBe(`connection.options.commandTimeout must be ${RANGE}`)
    })

    it.each([1, MAX])('accepts %s, the ends of the supported range', (ok) => {
      const opts = { connection: { options: { host: 'redis.internal', commandTimeout: ok } } }
      expect(reasonOf(opts)).toBeUndefined()
    })
  })

  it('accepts both options left out', () => {
    expect(reasonOf({ connection: { options: { host: 'redis.internal' } } })).toBeUndefined()
  })

  it.each([null, 'redis.internal', 7])(
    'does not read a timer from options that are %p',
    (notAnObject) => {
      const opts = { connection: { options: notAnObject as never } }
      expect(reasonOf(opts)).toBeUndefined()
    }
  )

  it('checks the options beside a url as well', () => {
    const opts = { connection: { url: 'redis://x', options: { commandTimeout: MAX + 1 } } }
    expect(reasonOf(opts)).toBe(`connection.options.commandTimeout must be ${RANGE}`)
  })

  it.each(BAD)('keeps refusing commandTimeoutMs %s, the plain path to the same timer', (bad) => {
    const opts = { connection: { url: 'redis://x' }, commandTimeoutMs: bad }
    expect(reasonOf(opts)).toBe(`commandTimeoutMs must be ${RANGE}`)
  })

  it('accepts commandTimeoutMs at the top of the range', () => {
    expect(reasonOf({ connection: { url: 'redis://x' }, commandTimeoutMs: MAX })).toBeUndefined()
  })
})
