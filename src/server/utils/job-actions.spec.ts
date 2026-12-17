/**
 * @fileoverview Unit tests for the two writes on one job: a write starts in the turn that checks
 * whether the caller is still waiting, with no await between the check and the write, and does not
 * start at all once the caller is not.
 * @layer server/utils
 */

import type { Job } from 'bullmq'
import { removeSingleJob, retryFailedJob } from './job-actions'

/** A stand-in job in `state` whose write `write` records whether a microtask ran before it. */
function jobIn(
  state: string,
  write: 'retry' | 'remove',
  seen: { passedAtWrite: boolean | undefined; turnPassed: boolean }
): Job {
  return {
    getState: jest.fn().mockResolvedValue(state),
    [write]: jest.fn().mockImplementation(() => {
      seen.passedAtWrite = seen.turnPassed
      return Promise.resolve(undefined)
    })
  } as unknown as Job
}

describe.each([
  ['retryFailedJob', retryFailedJob, 'failed', 'retry'],
  ['removeSingleJob', removeSingleJob, 'completed', 'remove']
] as const)('%s', (_name, action, state, write) => {
  it('starts the write in the same turn as the check that the caller still waits', async () => {
    const seen = { turnPassed: false, passedAtWrite: undefined as boolean | undefined }
    const job = jobIn(state, write, seen)
    const live = (): boolean => {
      queueMicrotask(() => {
        seen.turnPassed = true
      })
      return true
    }

    await action(job, live)

    expect(seen.passedAtWrite).toBe(false)
  })

  it('starts no write for a caller that is no longer waiting', async () => {
    const seen = { turnPassed: false, passedAtWrite: undefined }
    const job = jobIn(state, write, seen)

    await expect(action(job, () => false)).rejects.toThrow(Error)

    expect(job[write as 'retry']).not.toHaveBeenCalled()
  })
})

describe('a job the state read cannot find, and a job waiting by priority', () => {
  it('removes a prioritized job, which is a waiting one', async () => {
    const seen = { turnPassed: false, passedAtWrite: undefined as boolean | undefined }
    const job = jobIn('prioritized', 'remove', seen)

    await expect(removeSingleJob(job, () => true)).resolves.toBe('removed')
  })

  it.each([
    ['removeSingleJob', removeSingleJob, 'remove'],
    ['retryFailedJob', retryFailedJob, 'retry']
  ] as const)(
    '%s reports a job whose state is unknown as missing and writes nothing',
    async (_n, action, write) => {
      const seen = { turnPassed: false, passedAtWrite: undefined as boolean | undefined }
      const job = jobIn('unknown', write, seen)

      await expect(action(job, () => true)).resolves.toBe('missing')
      expect(job[write as 'retry']).not.toHaveBeenCalled()
    }
  )
})
