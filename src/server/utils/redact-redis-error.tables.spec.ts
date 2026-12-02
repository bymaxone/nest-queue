/**
 * @fileoverview Pins the wrappers whose copied text a Redis error is redacted from, as a literal copy:
 * a wrapper dropped from the table leaves its copied text in the log.
 * @layer server/utils
 */

import { WRAPPERS } from './redact-redis-error'

describe('the wrappers a Redis error is redacted from', () => {
  it('names each opening, the marker the copied text follows, the fixed message and whether it is coded', () => {
    expect(WRAPPERS).toStrictEqual([
      {
        opening: 'All sentinels are unreachable',
        marker: ' Last error: ',
        message: 'All sentinels are unreachable; the text of the last error is not kept',
        coded: true
      },
      {
        opening: 'Command queue state error',
        marker: ' Last reply: ',
        message: 'Command queue state error; the text of the last reply is not kept',
        coded: false
      },
      {
        opening: 'Command queue state error',
        marker: ' Last error: ',
        message: 'Command queue state error; the text of the last reply is not kept',
        coded: true
      },
      {
        opening: 'failed to connect to sentinel ',
        marker: ' because ',
        message: 'A sentinel could not be reached; the text of the error is not kept',
        coded: true
      },
      {
        opening: 'Too many Cluster redirections',
        marker: ' Last error: ',
        message: 'Too many Cluster redirections; the text of the last error is not kept',
        coded: false
      },
      {
        opening: 'Failed to add repeatable job for next iteration: ',
        marker: 'iteration: ',
        message: 'A job scheduler iteration was not added; the text of the cause is not kept',
        coded: true
      }
    ])
  })
})
