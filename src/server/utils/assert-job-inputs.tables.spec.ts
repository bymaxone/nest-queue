/**
 * @fileoverview Pins the keys of a flow node that are read by name, as a literal copy.
 * @layer server/utils
 */

import { FLOW_NODE_KEYS } from './assert-job-inputs'

describe('the keys of a flow node', () => {
  it('names the six keys read from each node', () => {
    expect(FLOW_NODE_KEYS).toStrictEqual([
      'name',
      'queueName',
      'data',
      'prefix',
      'opts',
      'children'
    ])
  })
})
