/**
 * @fileoverview Unit test for the prototype guard `bounded` runs itself, in the step that awaits
 * the wait, on top of the one the wait runs when it starts.
 * @layer admin/utils
 */

import { QueueException } from '@bymax-one/nest-queue'
import { bounded } from './bounded'
import * as guard from '../../server/connection/prototype-guard'

type Guard = typeof guard

jest.mock('../../server/connection/prototype-guard', () => {
  const actual = jest.requireActual<Guard>('../../server/connection/prototype-guard')
  return { ...actual, assertPrototypeClean: jest.fn(actual.assertPrototypeClean) }
})

describe('bounded and the prototype guard', () => {
  it('checks the prototype in the step that awaits the wait, after the wait checked it', async () => {
    const spy = guard.assertPrototypeClean as jest.Mock
    spy.mockClear()

    await bounded('op', 1000, () => Promise.resolve(1))

    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('refuses a call while Object.prototype carries a planted key, and runs nothing', async () => {
    const run = jest.fn().mockResolvedValue(1)
    Object.defineProperty(Object.prototype, 'planted', {
      value: 1,
      configurable: true,
      enumerable: false
    })
    try {
      const failure = await bounded('op', 1000, run).catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(QueueException)
      expect((failure as QueueException).getResponse()).toMatchObject({
        error: { code: 'queue.invalid_options' }
      })
    } finally {
      Reflect.deleteProperty(Object.prototype, 'planted')
    }
  })
})
