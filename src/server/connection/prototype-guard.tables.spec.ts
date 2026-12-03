/**
 * @fileoverview Pins the two lists the prototype guard reads its baseline through, as literal copies.
 * @layer server/connection
 */

import { BASELINE_GLOBALS, FIELD_NAMES } from './prototype-guard'

describe('the lists the prototype guard reads its baseline through', () => {
  it('names the six fields of a property descriptor', () => {
    expect(FIELD_NAMES).toStrictEqual([
      'value',
      'get',
      'set',
      'writable',
      'enumerable',
      'configurable'
    ])
  })

  it('names the globals whose built-ins are compared against the baseline', () => {
    expect(BASELINE_GLOBALS).toStrictEqual([
      'Object',
      'Reflect',
      'Array',
      'Number',
      'String',
      'Function',
      'Symbol',
      'JSON',
      'Set',
      'Map',
      'RegExp',
      'WeakMap',
      'WeakSet',
      'Boolean',
      'BigInt',
      'Buffer'
    ])
  })
})
