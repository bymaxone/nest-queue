/**
 * @fileoverview Unit tests for the two bulk writes on a queue's failed set: requeue and discard. Both
 * touch at most `limit` jobs, oldest first, report whether more matching jobs remain, send no write
 * in a dry run, and once a write has been made return what was done instead of failing when the
 * time for more runs out. `Queue` is a stand-in.
 * @layer server/utils
 */

import type { Queue } from 'bullmq'
import { discardFailedJobs, requeueFailedJobs } from './bulk-actions'
import type { BulkClock, BulkOutcome } from './bulk-actions'

/** A failed job that finished at `finishedOn`, whose retry is `retry`. */
function failed(
  finishedOn: number | undefined,
  state = 'failed'
): { finishedOn: number | undefined; getState: jest.Mock; retry: jest.Mock } {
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

    expect(outcome).toStrictEqual({
      affected: 3,
      remaining: 2,
      isComplete: false,
      isOutcomeKnown: true
    })
    expect(jobs.map((job) => job.retry.mock.calls.length)).toStrictEqual([1, 1, 1, 0, 0])
  })

  it('is complete when the failed set holds no more than `limit` jobs', async () => {
    const { queue } = queueOf([failed(1), failed(2)], { counts: [2, 0] })

    const outcome = await requeueFailedJobs(queue, { limit: 2, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({
      affected: 2,
      remaining: 0,
      isComplete: true,
      isOutcomeKnown: true
    })
  })

  it('takes only the jobs that finished at or before the cutoff', async () => {
    const jobs = [failed(10), failed(20), failed(30)]
    const { queue } = queueOf(jobs, { counts: [3, 1] })

    const outcome = await requeueFailedJobs(queue, { limit: 10, before: 20, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({
      affected: 2,
      remaining: 1,
      isComplete: true,
      isOutcomeKnown: true
    })
    expect(jobs[2]?.retry).not.toHaveBeenCalled()
  })

  it('does not count a job that left the failed state before its retry', async () => {
    const jobs = [failed(1, 'waiting'), failed(2)]
    const { queue } = queueOf(jobs, { counts: [2, 1] })

    const outcome = await requeueFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)

    expect(outcome.affected).toBe(1)
    expect(jobs[0]?.retry).not.toHaveBeenCalled()
  })

  it('keeps a job with no finish time when there is no cutoff', async () => {
    const { queue } = queueOf([failed(undefined)], { counts: [1, 0] })

    const outcome = await requeueFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)

    expect(outcome.affected).toBe(1)
  })

  it('stops a cutoff read at a job with no finish time', async () => {
    const odd = failed(undefined)
    const { queue } = queueOf([failed(10), odd], { counts: [2, 1] })

    const outcome = await requeueFailedJobs(queue, { limit: 5, before: 20, isDryRun: false }, OPEN)

    expect(outcome.affected).toBe(1)
    expect(odd.retry).not.toHaveBeenCalled()
  })

  it('reports the failed count read after the writes, not an estimate', async () => {
    const { queue } = queueOf([failed(1)], { counts: [1, 7] })

    const outcome = await requeueFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)

    expect(outcome.remaining).toBe(7)
  })

  it('lets a failure of a retry after the first write reach the caller', async () => {
    const jobs = [failed(1), failed(2)]
    jobs[1]?.retry.mockRejectedValue(new Error('boom'))
    const { queue } = queueOf(jobs, { counts: [2, 1] })

    await expect(requeueFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)).rejects.toThrow(
      'boom'
    )
  })

  describe.each([[false], [true]])('with isDryRun %s', (isDryRun) => {
    it('reports the counts a real run gives on the same failed set', async () => {
      const jobs = [failed(1), failed(2), failed(3), failed(4)]
      const { queue } = queueOf(jobs, { counts: [4, 1] })

      const outcome = await requeueFailedJobs(queue, { limit: 3, isDryRun }, OPEN)

      expect(outcome).toStrictEqual({
        affected: 3,
        remaining: 1,
        isComplete: false,
        isOutcomeKnown: true
      })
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

    expect(outcome).toStrictEqual({
      affected: 3,
      remaining: 47,
      isComplete: false,
      isOutcomeKnown: true
    })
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

    expect(outcome).toStrictEqual({
      affected: 1,
      remaining: 4,
      isComplete: false,
      isOutcomeKnown: true
    })
    expect(jobs[1]?.retry).not.toHaveBeenCalled()
  })

  it('estimates what remains when the count after the writes fails', async () => {
    const jobs = [failed(1), failed(2)]
    const { queue, count } = queueOf(jobs, { counts: [5] })
    count.mockResolvedValueOnce(5).mockRejectedValueOnce(new Error('down'))

    const outcome = await requeueFailedJobs(queue, { limit: 2, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({
      affected: 2,
      remaining: 3,
      isComplete: true,
      isOutcomeKnown: true
    })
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

    expect(outcome).toStrictEqual({
      affected: 2,
      remaining: 0,
      isComplete: true,
      isOutcomeKnown: true
    })
  })

  it('looks for one more matching job when the limit was reached', async () => {
    const { queue, getJobs } = queueOf([failed(1)], { cleaned: ['a', 'b'], counts: [3, 1] })

    const outcome = await discardFailedJobs(queue, { limit: 2, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({
      affected: 2,
      remaining: 1,
      isComplete: false,
      isOutcomeKnown: true
    })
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

      expect(outcome).toStrictEqual({
        affected: 3,
        remaining: 1,
        isComplete: false,
        isOutcomeKnown: true
      })
      expect(clean).toHaveBeenCalledTimes(isDryRun ? 0 : 1)
    })
  })

  it('estimates what remains when the count after the removal fails', async () => {
    const { queue, count } = queueOf([], { cleaned: ['a'] })
    count.mockResolvedValueOnce(4).mockRejectedValueOnce(new Error('down'))

    const outcome = await discardFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)

    expect(outcome).toStrictEqual({
      affected: 1,
      remaining: 3,
      isComplete: true,
      isOutcomeKnown: true
    })
  })
})

describe('discardFailedJobs in chunks', () => {
  it.each([
    { title: 'a cutoff in the past', before: 7_000, now: 10_000 },
    { title: 'a cutoff the clock has not reached', before: 20_000, now: 10_000 },
    { title: 'a cutoff equal to the clock', before: 10_000, now: 10_000 }
  ])(
    'judges every chunk against the same cutoff for $title, however long chunks take',
    async ({ before, now }) => {
      jest.useFakeTimers().setSystemTime(now)
      const { queue, clean } = queueOf([], { counts: [0, 0] })
      const cutoffs: number[] = []
      clean.mockImplementation((grace: number, asked: number) => {
        cutoffs.push(Date.now() - grace)
        jest.setSystemTime(Date.now() + 100)
        return Promise.resolve(Array.from({ length: asked }, (_, index) => String(index)))
      })

      await discardFailedJobs(queue, { limit: 1200, before, isDryRun: false }, OPEN)
      jest.useRealTimers()

      expect(cutoffs).toHaveLength(3)
      for (const cutoff of cutoffs) expect(cutoff).toBeLessThanOrEqual(before)
      if (before <= now) expect(cutoffs).toStrictEqual([before, before, before])
    }
  )

  it('asks for no grace in any chunk when there is no cutoff', async () => {
    const { queue, clean } = queueOf([], { counts: [0, 0] })
    clean.mockImplementation((_grace: number, asked: number) =>
      Promise.resolve(Array.from({ length: asked }, (_, index) => String(index)))
    )

    await discardFailedJobs(queue, { limit: 1200, isDryRun: false }, OPEN)

    expect((clean.mock.calls as number[][]).map((call) => call[0])).toStrictEqual([0, 0, 0])
  })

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
    expect(outcome).toStrictEqual({
      affected: 500,
      remaining: 400,
      isComplete: false,
      isOutcomeKnown: true
    })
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

    expect(outcome).toStrictEqual({
      affected: 500,
      remaining: 400,
      isComplete: false,
      isOutcomeKnown: true
    })
  })

  it('starts nothing for a caller that is no longer waiting', async () => {
    const { queue, clean } = queueOf([])

    await expect(
      discardFailedJobs(queue, { limit: 5, isDryRun: false }, { live: () => false, left: () => 0 })
    ).rejects.toThrow(Error)

    expect(clean).not.toHaveBeenCalled()
  })

  it('writes the first chunk even when only the margin is left, since a first write is never skipped', async () => {
    const { queue, clean } = queueOf([], { cleaned: ['a'], counts: [1, 0] })

    const outcome = await discardFailedJobs(
      queue,
      { limit: 5, isDryRun: false },
      { live: () => true, left: () => 5 }
    )

    expect(clean).toHaveBeenCalledTimes(1)
    expect(outcome.affected).toBe(1)
  })

  it('returns what was done when the caller stops waiting after the first chunk', async () => {
    const { queue, clean } = queueOf([], { counts: [900, 400] })
    let live = true
    clean.mockImplementation((_grace: number, asked: number) => {
      live = false
      return Promise.resolve(Array.from({ length: asked }, (_, index) => String(index)))
    })

    const outcome = await discardFailedJobs(
      queue,
      { limit: 1000, isDryRun: false },
      { live: () => live, left: () => 10_000 }
    )

    expect(clean).toHaveBeenCalledTimes(1)
    expect(outcome).toStrictEqual({
      affected: 500,
      remaining: 400,
      isComplete: false,
      isOutcomeKnown: true
    })
  })

  it('lets a failure of a later chunk reach the caller', async () => {
    const { queue, clean } = queueOf([], { counts: [900, 400] })
    clean
      .mockImplementationOnce((_grace: number, asked: number) =>
        Promise.resolve(Array.from({ length: asked }, (_, index) => String(index)))
      )
      .mockRejectedValueOnce(new Error('boom'))

    await expect(discardFailedJobs(queue, { limit: 1000, isDryRun: false }, OPEN)).rejects.toThrow(
      'boom'
    )
  })

  it('does not look for leftovers when fewer than `limit` jobs were removed', async () => {
    const { queue, getJobs } = queueOf([failed(1)], { cleaned: ['a'], counts: [2, 1] })

    const outcome = await discardFailedJobs(queue, { limit: 5, isDryRun: false }, OPEN)

    expect(outcome.isComplete).toBe(true)
    expect(getJobs).not.toHaveBeenCalled()
  })

  it.each([
    [1, 3, true],
    [3, 3, true],
    [4, 3, false]
  ])('a dry run over %i failed jobs with limit %i is complete: %s', async (found, limit, done) => {
    const jobs = Array.from({ length: found }, (_, index) => failed(index + 1))
    const { queue } = queueOf(jobs, { counts: [found, found] })

    const outcome = await discardFailedJobs(queue, { limit, isDryRun: true }, OPEN)

    expect(outcome.isComplete).toBe(done)
  })
})

/** A promise the test settles by hand. */
function gate<T>(): { promise: Promise<T>; open: (value: T) => void } {
  let open: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

/** A clock that runs out `ms` from now and whose caller keeps waiting, as a returned call's does. */
function clockFor(ms: number): BulkClock {
  const end = Date.now() + ms
  return { live: () => true, left: () => end - Date.now() }
}

/** One step run under the time the call has left, which is still pending when that time ends. */
interface LateStep {
  readonly run: () => Promise<BulkOutcome>
  /** Lets the pending step finish, after the result was returned. */
  readonly finish: () => void
  /** The writes started so far. */
  readonly writes: () => number
  readonly expected: BulkOutcome
}

const LATE_STEPS: readonly [string, () => LateStep][] = [
  [
    'the next retry',
    (): LateStep => {
      const [first, second] = [failed(1), failed(2)] as const
      const lookup = gate<string>()
      second.getState.mockReturnValue(lookup.promise)
      const { queue } = queueOf([first, second], { counts: [2, 1] })
      return {
        run: (): Promise<BulkOutcome> =>
          requeueFailedJobs(queue, { limit: 2, isDryRun: false }, clockFor(70)),
        finish: (): void => {
          lookup.open('failed')
        },
        writes: () => first.retry.mock.calls.length + second.retry.mock.calls.length,
        expected: { affected: 1, remaining: 1, isComplete: false, isOutcomeKnown: false }
      }
    }
  ],
  [
    'the next clean chunk, which is a write already in flight',
    (): LateStep => {
      const chunk = gate<string[]>()
      const full = Array.from({ length: 500 }, (_, index) => String(index))
      const { queue, clean } = queueOf([], { counts: [1200, 700] })
      clean.mockResolvedValueOnce(full).mockReturnValueOnce(chunk.promise)
      return {
        run: (): Promise<BulkOutcome> =>
          discardFailedJobs(queue, { limit: 1000, isDryRun: false }, clockFor(70)),
        finish: (): void => {
          chunk.open(full)
        },
        writes: () => clean.mock.calls.length,
        expected: { affected: 500, remaining: 700, isComplete: false, isOutcomeKnown: false }
      }
    }
  ],
  [
    'the read for a leftover job',
    (): LateStep => {
      const probe = gate<never[]>()
      const { queue, clean, getJobs } = queueOf([], { cleaned: ['1'], counts: [3, 2] })
      getJobs.mockReturnValue(probe.promise)
      return {
        run: (): Promise<BulkOutcome> =>
          discardFailedJobs(queue, { limit: 1, isDryRun: false }, clockFor(70)),
        finish: (): void => {
          probe.open([])
        },
        writes: () => clean.mock.calls.length,
        expected: { affected: 1, remaining: 2, isComplete: false, isOutcomeKnown: true }
      }
    }
  ],
  [
    'the count after the writes',
    (): LateStep => {
      const total = gate<number>()
      const only = failed(1)
      const { queue, count } = queueOf([only])
      count.mockResolvedValueOnce(2).mockReturnValueOnce(total.promise)
      return {
        run: (): Promise<BulkOutcome> =>
          requeueFailedJobs(queue, { limit: 1, isDryRun: false }, clockFor(70)),
        finish: (): void => {
          total.open(0)
        },
        writes: () => only.retry.mock.calls.length,
        expected: { affected: 1, remaining: 1, isComplete: true, isOutcomeKnown: true }
      }
    }
  ]
]

describe('a bulk write whose result has been returned', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it.each(LATE_STEPS)(
    'starts no write when %s finishes late, and counts only what had resolved',
    async (_name, build) => {
      const step = build()
      const run = step.run()
      await jest.advanceTimersByTimeAsync(60)
      const outcome = await run
      const atResult = step.writes()

      step.finish()
      await jest.advanceTimersByTimeAsync(100)

      expect(outcome).toStrictEqual(step.expected)
      expect(step.writes()).toBe(atResult)
    }
  )
})

describe('a dry run over a failed set that grew after it was counted', () => {
  /** A job failing between the count and the read must not make the estimate negative. */
  it.each([
    ['requeueFailedJobs', requeueFailedJobs],
    ['discardFailedJobs', discardFailedJobs]
  ])('%s never reports a negative remaining count', async (_name, run) => {
    const { queue } = queueOf([failed(1)], { counts: [0] })

    const outcome = await run(queue, { limit: 5, isDryRun: true }, OPEN)

    expect(outcome.remaining).toBe(0)
    expect(outcome.affected).toBe(1)
  })
})
