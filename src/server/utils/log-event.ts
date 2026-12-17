/**
 * @fileoverview The operational log events of the library. Every one is an object message handed to
 * the plain Nest `Logger`: `{ event, message, ...fields }`, so a logger that writes objects as
 * fields (`@bymax-one/nest-logger`) keeps them as data and Nest's default console logger still
 * prints them readably. `message` holds the library's own text, and the error that caused an event
 * travels under `err`, with a Redis reply cut to its code.
 * @layer server/utils
 */

import type { Logger } from '@nestjs/common'
import { isGuardRefusal } from '../connection/prototype-guard'
import { redactRedisError } from './redact-redis-error'

/** The logger methods the library writes through. */
type EventLogger = Pick<Logger, 'log' | 'warn' | 'error'>

/** Every code a log event of the library carries, in the order the README lists them. */
export const QUEUE_LOG_EVENTS = {
  /** The module finished closing its queues, flow producer and connection. */
  SHUTDOWN_COMPLETE: 'QUEUE_SHUTDOWN_COMPLETE',
  /** A worker did not drain within the shutdown budget and was stopped. */
  WORKER_DRAIN_TIMEOUT: 'QUEUE_WORKER_DRAIN_TIMEOUT',
  /** A worker failed to close and was stopped. */
  WORKER_CLOSE_FAILED: 'QUEUE_WORKER_CLOSE_FAILED',
  /** What a sandboxed job of this worker produces after the shutdown is not dropped. */
  SANDBOX_SHUTDOWN_UNGUARDED: 'QUEUE_SANDBOX_SHUTDOWN_UNGUARDED',
  /** A queue could not be drained on shutdown. */
  QUEUE_DRAIN_FAILED: 'QUEUE_DRAIN_FAILED',
  /** A Redis connection the module uses emitted an error. */
  CLIENT_ERROR: 'QUEUE_CLIENT_ERROR',
  /** A Queue, Worker, QueueEvents or FlowProducer emitted an error. */
  EMITTER_ERROR: 'QUEUE_EMITTER_ERROR',
  /** An `@OnWorkerEvent` or `@OnQueueEvent` handler threw or rejected. */
  EVENT_HANDLER_FAILED: 'QUEUE_EVENT_HANDLER_FAILED',
  /** A processor registered without a concurrency got the default. */
  CONCURRENCY_DEFAULTED: 'QUEUE_CONCURRENCY_DEFAULTED',
  /** A provider names a `@Processor` class as its constructor without having it in its chain. */
  PROCESSOR_NOT_REGISTERED: 'QUEUE_PROCESSOR_NOT_REGISTERED',
  /** An observer threw from the hook that reports how an attempt ended. */
  OBSERVER_FAILED: 'QUEUE_OBSERVER_FAILED',
  /** The shared client keeps commands queued for as long as an outage lasts. */
  UNBOUNDED_RETRIES: 'QUEUE_UNBOUNDED_RETRIES',
  /** The prototype guard refused where the library could not throw, so it failed closed. */
  GUARD_REFUSED: 'QUEUE_GUARD_REFUSED',
  /** The guard refused before a job ran, so the job went back to the delayed set. */
  JOB_DEFERRED_GUARD_REFUSED: 'QUEUE_JOB_DEFERRED_GUARD_REFUSED',
  /** An attempt of a job failed; one line for each failed attempt, not one for each job. */
  JOB_FAILED: 'QUEUE_JOB_FAILED',
  /** The audit sink of an administration action threw, rejected or did not answer in time. */
  AUDIT_RECORD_LOST: 'QUEUE_AUDIT_RECORD_LOST',
  /** An administration action was refused for want of a usable actor, so no event could name one. */
  ADMIN_ACTOR_REFUSED: 'QUEUE_ADMIN_ACTOR_REFUSED'
} as const

/** A code of {@link QUEUE_LOG_EVENTS}. */
export type QueueLogEvent = (typeof QUEUE_LOG_EVENTS)[keyof typeof QUEUE_LOG_EVENTS]

/** One log event: its code, the text, and its fields. */
export interface QueueLogMessage {
  /** The code of the event. */
  readonly event: QueueLogEvent
  /** The text a log reader sees. */
  readonly message: string
  /** What caused the event, never as text in `message`; a Redis reply is replaced by its code. */
  readonly err?: unknown
  /**
   * Fields of the event: closed or numeric values, queue names, and for a failed job its name and id,
   * cut to a bound; never a payload or the text of an error.
   */
  readonly [field: string]: unknown
}

/**
 * Build a log event.
 *
 * @param event - The code of the event.
 * @param message - The text.
 * @param fields - Closed or numeric values, queue names, and for a failed job its name and id,
 * cut to a bound; never a payload or the text of an error.
 */
export function logEvent(
  event: QueueLogEvent,
  message: string,
  fields: Readonly<Record<string, string | number | boolean>> = {}
): QueueLogMessage {
  return { event, message, ...fields }
}

/**
 * Build the log event of a failure. The error is carried under `err`, where a logger that knows
 * errors serialises it; it is never put in `message`, which holds the library's own text only. An
 * error that holds a Redis reply is carried as its code and a fixed message; any other is the value
 * itself.
 *
 * @param event - The code of the event.
 * @param message - The text, with nothing of the error in it.
 * @param err - What was thrown or emitted.
 * @param fields - Closed or numeric values and queue names; never a payload or the text of an error.
 */
export function logFailure(
  event: QueueLogEvent,
  message: string,
  err: unknown,
  fields: Readonly<Record<string, string | number | boolean>>
): QueueLogMessage {
  return { event, message, ...fields, err: redactRedisError(err) }
}

/**
 * Hand a log event to the logger, and absorb a throw of that logger. A host may replace Nest's
 * logger with `app.useLogger`, and a logger of its own can throw; the throw would escape from the
 * library code that reports a fault: a listener of an `error` event, a shutdown step, a failure
 * path. A promise the host logger returns is out of reach: Nest's `Logger` does not return it, so
 * the rejection of an asynchronous transport is dropped, becomes an unhandled rejection and ends
 * the process with exit code 1 unless the application handles `unhandledRejection`.
 *
 * @param logger - The logger of the class that reports the event.
 * @param level - How serious the event is.
 * @param message - The event, built with {@link logEvent} or {@link logFailure}.
 */
export function writeLog(
  logger: EventLogger,
  level: 'log' | 'warn' | 'error',
  message: QueueLogMessage
): void {
  try {
    logger[level](message)
  } catch {
    // A logger that throws must not fail the code that was reporting something else.
  }
}

/**
 * Report a refusal of the prototype guard where the code cannot throw it (a health check, a
 * teardown) and fails closed instead, as loudly as the outage that would otherwise be reported. Any
 * other error is left to its own handler.
 *
 * @param logger - Where the refusal is written.
 * @param err - What was caught.
 * @param site - Which path failed closed.
 */
export function reportRefusal(logger: EventLogger, err: unknown, site: string): void {
  if (!isGuardRefusal(err)) return
  writeLog(
    logger,
    'error',
    logFailure(QUEUE_LOG_EVENTS.GUARD_REFUSED, 'The prototype guard refused; failed closed', err, {
      site
    })
  )
}

/** How long after a line the next one of the same worker waits. */
const REPORT_INTERVAL_MS = 60_000

// Taken when the module is loaded: the report runs while the guard is refusing. The clock is
// monotonic, so a change of the wall clock does not silence the line.
const monotonic = performance.now.bind(performance)

/** The report of one worker's deferred jobs. */
export interface DeferredReport {
  /** Call it once for each job moved to the delayed set. */
  readonly deferred: () => void
  /** Cancel the pending line and arm no more: call it when the worker closes. */
  readonly stop: () => void
}

/**
 * Build the report of one worker's deferred jobs. The first deferred job is logged at once; the ones
 * deferred in the minute after a line are counted and written by one timer at the end of that minute,
 * or by the next deferral if it comes first. The timer does not keep the process alive, and `stop`
 * clears it, so a burst that ends the worker's life is not written.
 *
 * @param logger - Where the line is written.
 * @param queue - The queue of the worker.
 * @param now - The clock, in milliseconds.
 * @returns The call for each deferred job, and the call that ends the report.
 * @example
 * const report = deferredJobReport(logger, 'email')
 * report.deferred()
 * report.stop()
 */
export function deferredJobReport(
  logger: Pick<Logger, 'log' | 'warn' | 'error'>,
  queue: string,
  now: () => number = monotonic
): DeferredReport {
  let count = 0
  let reportedAt = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const cancel = (): void => {
    clearTimeout(timer)
    timer = undefined
  }
  const write = (at: number): void => {
    writeLog(
      logger,
      'warn',
      logEvent(
        QUEUE_LOG_EVENTS.JOB_DEFERRED_GUARD_REFUSED,
        'The prototype guard refused before a job ran; it went back to the delayed set',
        { queue, deferred: count }
      )
    )
    reportedAt = at
    count = 0
  }
  return {
    deferred: (): void => {
      count += 1
      const at = now()
      const waited = at - reportedAt
      if (waited >= REPORT_INTERVAL_MS) {
        cancel()
        write(at)
      } else if (timer === undefined && !stopped) {
        timer = setTimeout(() => {
          timer = undefined
          write(now())
        }, REPORT_INTERVAL_MS - waited)
        timer.unref()
      }
    },
    stop: (): void => {
      stopped = true
      cancel()
    }
  }
}
