/**
 * @fileoverview Unit test for the prototype guard `bounded` runs itself, in the step that awaits
 * the wait, on top of the one the wait runs when it starts.
 * @layer admin/utils
 */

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
})
