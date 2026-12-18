/**
 * @fileoverview Pins the table of repeat options, as a literal copy: an option dropped from it is not
 * read from the host's options.
 * @layer server/services
 */

import { REPEAT_OPTION_TABLE } from '../utils/repeat-options'

describe('the options of a repeat', () => {
  it('names every option a repeat can carry', () => {
    expect(REPEAT_OPTION_TABLE).toStrictEqual({
      endDate: true,
      startDate: true,
      pattern: true,
      key: true,
      limit: true,
      every: true,
      immediately: true,
      count: true,
      offset: true,
      prevMillis: true,
      jobId: true,
      tz: true
    })
  })
})
