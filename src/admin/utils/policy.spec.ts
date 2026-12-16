/**
 * @fileoverview Unit tests for reading the default job policy out of BullMQ job options.
 * @layer admin/utils
 */

import { backoffOf, defaultPolicyOf, retentionOf } from './policy'

describe('retentionOf', () => {
  it.each([
    [undefined, { kind: 'keep-all' }],
    [false, { kind: 'keep-all' }],
    [true, { kind: 'remove' }],
    [0, { kind: 'remove' }],
    [50, { kind: 'bounded', maxCount: 50, maxAgeSeconds: null }],
    [{ count: 10 }, { kind: 'bounded', maxCount: 10, maxAgeSeconds: null }],
    [{ age: 3600 }, { kind: 'bounded', maxCount: null, maxAgeSeconds: 3600 }],
    [
      { age: 3600, count: 5 },
      { kind: 'bounded', maxCount: 5, maxAgeSeconds: 3600 }
    ]
  ])('reads %p', (given, expected) => {
    expect(retentionOf(given)).toStrictEqual(expected)
  })
})

describe('backoffOf', () => {
  it('reports no backoff when there is none', () => {
    expect(backoffOf(undefined)).toBeNull()
  })

  it('reads a number as a fixed delay', () => {
    expect(backoffOf(500)).toStrictEqual({ type: 'fixed', delayMs: 500, jitter: null })
  })

  it('reads a full backoff', () => {
    expect(backoffOf({ type: 'exponential', delay: 1000, jitter: 0.5 })).toStrictEqual({
      type: 'exponential',
      delayMs: 1000,
      jitter: 0.5
    })
  })

  it('reads a backoff with no delay or jitter as zero and none', () => {
    expect(backoffOf({ type: 'custom' })).toStrictEqual({
      type: 'custom',
      delayMs: 0,
      jitter: null
    })
  })
})

describe('defaultPolicyOf', () => {
  it('reads the attempts, the backoff and both retentions', () => {
    expect(
      defaultPolicyOf({ attempts: 3, backoff: 100, removeOnComplete: true, removeOnFail: 20 })
    ).toStrictEqual({
      attempts: 3,
      backoff: { type: 'fixed', delayMs: 100, jitter: null },
      removeOnComplete: { kind: 'remove' },
      removeOnFail: { kind: 'bounded', maxCount: 20, maxAgeSeconds: null }
    })
  })

  it('counts one attempt when the options give none', () => {
    expect(defaultPolicyOf({}).attempts).toBe(1)
  })
})
