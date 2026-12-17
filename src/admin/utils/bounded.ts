/**
 * @fileoverview Runs one admin read under the module's deadline and reports a read that failed for
 * any reason other than a library error as the library's own unavailable error, with no cause text.
 * @layer admin/utils
 */

import { HttpStatus } from '@nestjs/common'
import { QUEUE_ERROR_CODES, QueueException } from '@bymax-one/nest-queue'

import { assertPrototypeClean } from '../../server/connection/prototype-guard'
import { startWait } from '../../server/utils/bounded-wait'

/** The error of a read that ended without an answer: Redis did not answer in time, or at all. */
export function unavailable(operation: string, detail: Record<string, unknown>): QueueException {
  return new QueueException(QUEUE_ERROR_CODES.CONNECTION_TIMEOUT, HttpStatus.SERVICE_UNAVAILABLE, {
    operation,
    ...detail
  })
}

/**
 * Starts one Redis read of a call, or refuses to once that call has settled. Every read an admin
 * call makes goes through it, the first and each one after, so a read that answers late cannot
 * start more work for a caller that was already answered.
 */
export type Step = <R>(read: () => Promise<R>) => Promise<R>

/**
 * Build the {@link Step} of a call from the probe that says whether it has settled. A step taken
 * after that rejects at once, without starting the read.
 *
 * @param operation - The public call, named in the error.
 * @param isSettled - Reports `true` once the call has been answered.
 */
export function stepOf(operation: string, isSettled: () => boolean): Step {
  return async (read) => {
    if (isSettled()) throw unavailable(operation, { reason: 'expired' })
    return read()
  }
}

/**
 * Run `run` and wait for it for at most `timeoutMs`.
 *
 * @param operation - The public call, named in the error.
 * @param timeoutMs - The deadline.
 * @param run - Starts the reads. It receives the {@link Step} every read it makes goes through.
 * @returns What `run` returned.
 * @throws {QueueException} The library's error when `run` threw one; `CONNECTION_TIMEOUT` (503)
 *   when the deadline passed or `run` failed with anything else.
 */
export async function bounded<T>(
  operation: string,
  timeoutMs: number,
  run: (step: Step) => Promise<T>
): Promise<T> {
  let isSettled = false
  const wait = startWait(run(stepOf(operation, () => isSettled)), timeoutMs)
  try {
    assertPrototypeClean()
    const outcome = await wait.result
    if (outcome.state === 'done') return outcome.v
    if (outcome.v instanceof QueueException) throw outcome.v
    throw unavailable(
      operation,
      outcome.state === 'expired' ? { timeoutMs } : { reason: 'unavailable' }
    )
  } finally {
    isSettled = true
    wait.release()
  }
}
