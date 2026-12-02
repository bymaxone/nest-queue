/**
 * @fileoverview The report of deferred jobs writes one line a minute and carries the count.
 * @layer server/utils
 */

import { deferredJobReport } from './log-event'

describe('deferredJobReport', () => {
  // A line per refused job would flood the log at the delay's pace, and no line leaves an operator
  // with a queue that loops in silence: the first job is reported, the rest of the minute is counted.
  it('logs the first deferred job, then one line a minute with the count since the last one', () => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() }
    let at = 0
    const { deferred } = deferredJobReport(logger, 'email', () => at)

    for (const time of [0, 1, 59_999, 60_000, 119_999, 120_000]) {
      at = time
      deferred()
    }

    expect(logger.warn.mock.calls).toEqual(
      [1, 3, 2].map((count) => [
        {
          event: 'QUEUE_JOB_DEFERRED_GUARD_REFUSED',
          message: 'The prototype guard refused before a job ran; it went back to the delayed set',
          queue: 'email',
          deferred: count
        }
      ])
    )
    expect(logger.log).not.toHaveBeenCalled()
    expect(logger.error).not.toHaveBeenCalled()
  })

  // A line that waited for the window to close would leave a loop silent for its first minute, or
  // for ever when it stops sooner: the first deferral of each window writes before it returns.
  it('writes inside the call that opens each window', () => {
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() }
    let at = 0
    const { deferred } = deferredJobReport(logger, 'email', () => at)

    deferred()
    expect(logger.warn).toHaveBeenCalledTimes(1)

    at = 60_000
    deferred()
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })

  describe('the line of a burst that ends inside a window', () => {
    const clock = (): number => Date.now()
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() }
    const counts = (): unknown[] =>
      logger.warn.mock.calls.map(([line]: [{ deferred: number }]) => line.deferred)

    beforeEach(() => {
      jest.useFakeTimers()
      logger.warn.mockClear()
    })

    afterEach(() => {
      jest.restoreAllMocks()
      jest.useRealTimers()
    })

    // Without the timer, a loop that stops after its first deferral of a minute leaves the rest
    // of the burst uncounted for ever.
    it('writes the count at the end of the window, by one timer', () => {
      const report = deferredJobReport(logger, 'email', clock)

      report.deferred()
      for (let i = 0; i < 4; i += 1) {
        jest.advanceTimersByTime(10)
        report.deferred()
      }

      expect(jest.getTimerCount()).toBe(1)
      jest.advanceTimersByTime(59_959)
      expect(counts()).toEqual([1])
      jest.advanceTimersByTime(1)
      expect(counts()).toEqual([1, 4])
      expect(jest.getTimerCount()).toBe(0)
    })

    // The window is measured from the line, so the timer waits for what is left of it.
    it('waits for what is left of the window, not for a whole one', () => {
      const report = deferredJobReport(logger, 'email', clock)

      report.deferred()
      jest.advanceTimersByTime(40_000)
      report.deferred()
      jest.advanceTimersByTime(19_999)
      expect(counts()).toEqual([1])
      jest.advanceTimersByTime(1)

      expect(counts()).toEqual([1, 1])
    })

    // A timer that kept the process alive would hold a finished worker's host open for a minute.
    it('does not keep the process alive', () => {
      const unref = jest.fn()
      const armed = global.setTimeout
      jest.spyOn(global, 'setTimeout').mockImplementation(((handler: () => void, ms: number) => {
        const timer = armed(handler, ms)
        const original = timer.unref.bind(timer)
        timer.unref = (): NodeJS.Timeout => {
          unref()
          return original()
        }
        return timer
      }) as typeof setTimeout)
      const report = deferredJobReport(logger, 'email', clock)

      report.deferred()
      report.deferred()

      expect(unref).toHaveBeenCalledTimes(1)
    })

    // The deferral that finds the window closed writes at once; a timer left behind would write
    // the same burst a second time.
    it('writes at once when a deferral finds the window closed, and drops the timer', () => {
      let at = 0
      const report = deferredJobReport(logger, 'email', () => at)

      report.deferred()
      at = 1
      report.deferred()
      expect(jest.getTimerCount()).toBe(1)
      at = 60_000
      report.deferred()

      expect(counts()).toEqual([1, 2])
      expect(jest.getTimerCount()).toBe(0)
      jest.advanceTimersByTime(120_000)
      expect(counts()).toEqual([1, 2])
    })

    it('leaves no timer behind once stopped with a count pending, and arms none after', () => {
      const report = deferredJobReport(logger, 'email', clock)

      report.deferred()
      report.deferred()
      expect(jest.getTimerCount()).toBe(1)
      report.stop()
      report.deferred()

      expect(jest.getTimerCount()).toBe(0)
      jest.advanceTimersByTime(120_000)
      expect(counts()).toEqual([1])
    })

    it('stops cleanly when nothing is pending', () => {
      const report = deferredJobReport(logger, 'email', clock)

      expect(() => {
        report.stop()
      }).not.toThrow()
    })
  })
})
