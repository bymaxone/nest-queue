/**
 * @fileoverview Unit tests for the two bulk writes on a queue's failed set: requeue and discard. Both
 * touch at most `limit` jobs, oldest first, report whether more matching jobs remain, send no write
 * in a dry run, and once a write has been made return what was done instead of failing when the
 * time for more runs out. `Queue` is a stand-in.
 * @layer server/utils
 */

import type { Queue } from 'bullmq'
import { discardFailedJobs, requeueFailedJobs } from './bulk-actions'
import type { BulkClock } from './bulk-actions'

/** A failed job that finished at `finishedOn`, whose retry is `retry`. */
function failed(
  finishedOn: number,
  state = 'failed'
): { finishedOn: number; getState: jest.Mock; retry: jest.Mock } {
  return {
    finishedOn,
    getState: jest.fn().mockResolvedValue(state),
    retry: jest.fn().mockResolvedValue(undefined)
  }
}

/** A queue whose failed set holds `jobs` (oldest first) and whose cleaning removes `cleaned` ids. */
function queueOf(
  jobs: readonly ReturnType<typeof failed>[],
  options: { cleaned?: readonly string[]; counts?: readonly number[] } = {}
): { queue: Queue; getJobs: jest.Mock; clean: jest.Mock; count: jest.Mock } {
  const counts = [...(options.counts ?? [jobs.length, jobs.length])]
  const getJobs = jest
    .fn()
    .mockImplementation((_types: string, start: number, end: number) =>
      Promise.resolve(jobs.slice(start, end + 1))
    )
  const clean = jest.fn().mockResolvedValue(options.cleaned ?? [])
  const count = jest.fn().mockImplementation(() => Promise.resolve(counts.shift() ?? 0))
  const queue = { getJobs, clean, getFailedCount: count } as unknown as Queue
  return { queue, getJobs, clean, count }
}

/** A clock whose caller always waits and whose time never runs out. */
const OPEN: BulkClock = { live: () => true, left: () => 10_000 }

describe('requeueFailedJobs', () => {
  it('reads the oldest failed jobs first, one more than the limit', async () => {
    const { queue, getJobs } = queueOf([failed(1), failed(2)])

    await requeueFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)

    expect(getJobs).toHaveBeenCalledWith('failed', 0, 5, true)
  })

  it('retries the oldest `limit` jobs and reports that more remain', async () => {
    const jobs = [failed(1), failed(2), failed(3), failed(4), failed(5)]
    const { queue } = queueOf(jobs, { counts: [5, 2] })

    const outcome = await requeueFailedJobs(queue, { limit: 3, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({ affected: 3, remaining: 2, isComplete: false })
    expect(jobs.map((job) => job.retry.mock.calls.length)).toStrictEqual([1, 1, 1, 0, 0])
  })

  it('is complete when the failed set holds no more than `limit` jobs', async () => {
    const { queue } = queueOf([failed(1), failed(2)], { counts: [2, 0] })

    const outcome = await requeueFailedJobs(queue, { limit: 2, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({ affected: 2, remaining: 0, isComplete: true })
  })

  it('takes only the jobs that finished at or before the cutoff', async () => {
    const jobs = [failed(10), failed(20), failed(30)]
    const { queue } = queueOf(jobs, { counts: [3, 1] })

    const outcome = await requeueFailedJobs(queue, { limit: 10, before: 20, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({ affected: 2, remaining: 1, isComplete: true })
    expect(jobs[2]?.retry).not.toHaveBeenCalled()
  })

  it('does not count a job that left the failed state before its retry', async () => {
    const jobs = [failed(1, 'waiting'), failed(2)]
    const { queue } = queueOf(jobs, { counts: [2, 1] })

    const outcome = await requeueFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)

    expect(outcome.affected).toBe(1)
    expect(jobs[0]?.retry).not.toHaveBeenCalled()
  })

  describe.each([[false], [true]])('with isDryRun %s', (isDryRun) => {
    it('reports the counts a real run gives on the same failed set', async () => {
      const jobs = [failed(1), failed(2), failed(3), failed(4)]
      const { queue } = queueOf(jobs, { counts: [4, 1] })

      const outcome = await requeueFailedJobs(queue, { limit: 3, isDryRun }, OPEN)

      expect(outcome).toStrictEqual({ affected: 3, remaining: 1, isComplete: false })
      expect(jobs.some((job) => job.retry.mock.calls.length > 0)).toBe(!isDryRun)
    })
  })

  it('returns what was done when the time for more writes runs out after the first', async () => {
    const jobs = Array.from({ length: 50 }, (_, index) => failed(index))
    const { queue } = queueOf(jobs, { counts: [50, 47] })
    let left = 100
    for (const job of jobs) {
      job.retry.mockImplementation(() => {
        left -= 30
        return Promise.resolve(undefined)
      })
    }

    const outcome = await requeueFailedJobs(
      queue,
      { limit: 50, isDryRun: false },
      { live: () => true, left: () => left }
    )

    expect(outcome).toStrictEqual({ affected: 3, remaining: 47, isComplete: false })
    expect(jobs.filter((job) => job.retry.mock.calls.length > 0)).toHaveLength(3)
  })

  it('stops after a write once the caller has stopped waiting', async () => {
    const jobs = [failed(1), failed(2)]
    const { queue } = queueOf(jobs, { counts: [5, 4] })
    let isLive = true
    jobs[0]?.retry.mockImplementation(() => {
      isLive = false
      return Promise.resolve(undefined)
    })

    const outcome = await requeueFailedJobs(
      queue,
      { limit: 2, isDryRun: false },
      { live: () => isLive, left: () => 10_000 }
    )

    expect(outcome).toStrictEqual({ affected: 1, remaining: 4, isComplete: false })
    expect(jobs[1]?.retry).not.toHaveBeenCalled()
  })

  it('estimates what remains when the count after the writes fails', async () => {
    const jobs = [failed(1), failed(2)]
    const { queue, count } = queueOf(jobs, { counts: [5] })
    count.mockResolvedValueOnce(5).mockRejectedValueOnce(new Error('down'))

    const outcome = await requeueFailedJobs(queue, { limit: 2, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({ affected: 2, remaining: 3, isComplete: true })
  })

  it('starts no write for a caller that is no longer waiting', async () => {
    const jobs = [failed(1)]
    const { queue } = queueOf(jobs)

    await expect(
      requeueFailedJobs(queue, { limit: 1, isDryRun: false }, { live: () => false, left: () => 0 })
    ).rejects.toThrow(Error)

    expect(jobs[0]?.retry).not.toHaveBeenCalled()
  })
})

describe('discardFailedJobs', () => {
  it('cleans the failed set with the grace the cutoff stands for and the limit', async () => {
    jest.useFakeTimers().setSystemTime(10_000)
    const { queue, clean } = queueOf([], { cleaned: ['a'], counts: [3, 2] })

    await discardFailedJobs(queue, { limit: 5, before: 7_000, isDryRun: false }, OPEN)

    expect(clean).toHaveBeenCalledWith(3_000, 5, 'failed')
    jest.useRealTimers()
  })

  it('cleans with no grace when there is no cutoff', async () => {
    const { queue, clean } = queueOf([], { cleaned: [], counts: [0, 0] })

    await discardFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)

    expect(clean).toHaveBeenCalledWith(0, 5, 'failed')
  })

  it('reports what was removed and that the set held no more', async () => {
    const { queue } = queueOf([], { cleaned: ['a', 'b'], counts: [2, 0] })

    const outcome = await discardFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({ affected: 2, remaining: 0, isComplete: true })
  })

  it('looks for one more matching job when the limit was reached', async () => {
    const { queue, getJobs } = queueOf([failed(1)], { cleaned: ['a', 'b'], counts: [3, 1] })

    const outcome = await discardFailedJobs(queue, { limit: 2, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({ affected: 2, remaining: 1, isComplete: false })
    expect(getJobs).toHaveBeenCalledWith('failed', 0, 0, true)
  })

  it('is complete when the limit was reached and no matching job is left', async () => {
    jest.useFakeTimers().setSystemTime(10_000)
    const { queue } = queueOf([failed(9_000)], { cleaned: ['a', 'b'], counts: [3, 1] })

    const outcome = await discardFailedJobs(
      queue,
      { limit: 2, before: 5_000, isDryRun: false },
      OPEN
    )

    expect(outcome.isComplete).toBe(true)
    jest.useRealTimers()
  })

  describe.each([[false], [true]])('with isDryRun %s', (isDryRun) => {
    it('reports the counts a real run gives on the same failed set', async () => {
      const jobs = [failed(1), failed(2), failed(3), failed(4)]
      const { queue, clean } = queueOf(jobs, { cleaned: ['1', '2', '3'], counts: [4, 1] })

      const outcome = await discardFailedJobs(queue, { limit: 3, isDryRun }, OPEN)

      expect(outcome).toStrictEqual({ affected: 3, remaining: 1, isComplete: false })
      expect(clean).toHaveBeenCalledTimes(isDryRun ? 0 : 1)
    })
  })

  it('estimates what remains when the count after the removal fails', async () => {
    const { queue, count } = queueOf([], { cleaned: ['a'] })
    count.mockResolvedValueOnce(4).mockRejectedValueOnce(new Error('down'))

    const outcome = await discardFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({ affected: 1, remaining: 3, isComplete: true })
  })
})

describe('discardFailedJobs in chunks', () => {
  it('asks for no more than one chunk at a time and keeps going while chunks come back full', async () => {
    const { queue, clean } = queueOf([], { counts: [0, 0] })
    clean.mockImplementation((_grace: number, asked: number) =>
      Promise.resolve(Array.from({ length: asked }, (_, index) => String(index)))
    )

    const outcome = await discardFailedJobs(queue, { limit: 1200, isDryRun: false }, OPEN)

    expect((clean.mock.calls as number[][]).map((call) => call[1])).toStrictEqual([500, 500, 200])
    expect(outcome.affected).toBe(1200)
  })

  it('stops between chunks once the caller has no time left, and reports what was done', async () => {
    const { queue, clean } = queueOf([failed(1)], { counts: [900, 400] })
    let left = 100
    clean.mockImplementation((_grace: number, asked: number) => {
      left -= 90
      return Promise.resolve(Array.from({ length: asked }, (_, index) => String(index)))
    })

    const outcome = await discardFailedJobs(
      queue,
      { limit: 1000, isDryRun: false },
      { live: () => true, left: () => left }
    )

    expect(clean).toHaveBeenCalledTimes(1)
    expect(outcome).toStrictEqual({ affected: 500, remaining: 400, isComplete: false })
  })

  it('does not probe for leftovers once the time is spent, and says it is not complete', async () => {
    const { queue, clean } = queueOf([failed(1)], { counts: [900, 400] })
    let left = 100
    clean.mockImplementation((_grace: number, asked: number) => {
      left = 10
      return Promise.resolve(Array.from({ length: asked }, (_, index) => String(index)))
    })

    const outcome = await discardFailedJobs(
      queue,
      { limit: 500, isDryRun: false },
      { live: () => true, left: () => left }
    )

    expect(outcome).toStrictEqual({ affected: 500, remaining: 400, isComplete: false })
  })

  it('starts nothing for a caller that is no longer waiting', async () => {
    const { queue, clean } = queueOf([])

    await expect(
      discardFailedJobs(queue, { limit: 5, isDryRun: false }, { live: () => false, left: () => 0 })
    ).rejects.toThrow(Error)

    expect(clean).not.toHaveBeenCalled()
  })
})
