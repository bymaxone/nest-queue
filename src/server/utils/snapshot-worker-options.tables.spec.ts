/**
 * @fileoverview Pins the table of worker options, as a literal copy.
 * @layer server/utils
 */

import { WORKER_OPTION_TABLE } from './snapshot-worker-options'

describe('the options of a worker', () => {
  it('names every option of the library worker options', () => {
    expect(WORKER_OPTION_TABLE).toStrictEqual({
      concurrency: true,
      limiter: true,
      autorun: true,
      lockDuration: true,
      stalledInterval: true,
      maxStalledCount: true,
      jobTimeoutMs: true
    })
  })
})
