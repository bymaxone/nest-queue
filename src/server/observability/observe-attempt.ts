/**
 * @fileoverview Runs one attempt of a job inside the observers' process span and tells them how it
 * ended and how long it took. The result and the error of the processor pass through untouched.
 * @layer server/observability
 */

import type { Job } from 'bullmq'
import { assertPrototypeClean } from '../connection/prototype-guard'
import { optionsOf, reportFailedMove } from './job-outcome'
import type { QueueObserverRegistry } from './queue-observer'
import { readTraceMetadata } from './trace-carrier'

/** The jobs whose processor was run under observation, by the object the worker holds. */
const attempted = new WeakSet<Job>()

/**
 * Tell the observers of each job BullMQ failed on `worker` without running its processor, which
 * {@link observeAttempt} therefore never saw. BullMQ fails such a job with its `UnrecoverableError`.
 * A `failed` with another error and no run is an attempt that ended before the processor, which may
 * be retried, and is not told.
 *
 * @param worker - A worker whose processor runs through {@link observeAttempt}.
 * @param registry - The observers of the module.
 * @param queue - The queue of the worker.
 */
export function observeUnrunFailures(
  worker: { on(event: 'failed', listener: (job: unknown, error: unknown) => void): unknown },
  registry: QueueObserverRegistry,
  queue: string
): void {
  worker.on('failed', (job, error) => {
    // BullMQ's types allow `failed` to carry no job.
    if (job === undefined || attempted.has(job as Job)) return
    // By name, as BullMQ itself recognises it besides `instanceof`.
    if ((error as Error).name === 'UnrecoverableError') registry.jobFailedWithoutRun({ queue })
  })
}

/**
 * Observe one attempt of `job`.
 *
 * @param registry - The observers of the module.
 * @param queue - The queue the job is taken from.
 * @param job - The job, as the worker received it.
 * @param run - The processor for this attempt.
 * @returns What `run` returns; a rejection of `run` is rethrown as it is.
 * @remarks A completed attempt is reported here, and a failed one once BullMQ has moved the job.
 * A prototype left polluted by the trace hooks is refused before `jobFinished` runs, so no observer is told the
 * attempt completed. A `jobFinished` hook that pollutes it fails the attempt after the observers were told `completed`.
 */
export async function observeAttempt<TResult>(
  registry: QueueObserverRegistry,
  queue: string,
  job: Job,
  run: () => Promise<TResult>
): Promise<TResult> {
  attempted.add(job)
  const started = performance.now()
  const seconds = (): number => (performance.now() - started) / 1000
  let result: TResult
  try {
    result = await registry.traceProcess(
      { queue, job: job.name },
      readTraceMetadata(optionsOf(job)?.telemetry?.metadata),
      run
    )
  } catch (error) {
    const durationSeconds = seconds()
    reportFailedMove(job, (outcome) => {
      registry.jobFinished({ queue, outcome, durationSeconds })
    })
    throw error
  }
  // The await above and the hooks run the host's code; the guard runs before each hook and the return
  // reads whatever a hook planted.
  assertPrototypeClean()
  registry.jobFinished({ queue, outcome: 'completed', durationSeconds: seconds() })
  assertPrototypeClean()
  return result
}
