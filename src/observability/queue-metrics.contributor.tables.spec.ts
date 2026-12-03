/**
 * @fileoverview Pins the job states the depth gauge reports, as a literal copy.
 * @layer observability
 */

import { DEPTH_STATES } from './queue-metrics.contributor'

describe('the states the depth gauge reports', () => {
  it('names the four states, in the order they are set', () => {
    expect(DEPTH_STATES).toStrictEqual(['waiting', 'active', 'delayed', 'failed'])
  })
})
