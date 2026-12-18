/**
 * @fileoverview Hands one audit event to the host's sink under a deadline. A sink that throws,
 * rejects or does not answer in time loses that one record: it is logged by action and reason only
 * (never by the event or the sink's error text) and the caller is never told.
 * @layer admin/utils
 */

import type { Logger } from '@nestjs/common'

import { startWait } from '../../server/utils/bounded-wait'
import { logEvent, QUEUE_LOG_EVENTS, writeLog } from '../../server/utils/log-event'
import type { IQueueAdminAuditSink, QueueAdminAuditEvent } from '../types/admin.types'

/**
 * How long to wait for the sink: what is left of the call's deadline, but never less than
 * 100 ms, so a call whose action used its whole deadline still gives the sink a
 * moment to answer.
 *
 * @param deadlineAt - The epoch time in milliseconds at which the call's deadline passes.
 * @param now - The current epoch time in milliseconds.
 */
export function sinkWaitMs(deadlineAt: number, now: number): number {
  return Math.max(100, deadlineAt - now)
}

/** Calls the sink inside an async frame, so a synchronous throw becomes a rejection. */
async function hand(sink: IQueueAdminAuditSink, event: QueueAdminAuditEvent): Promise<void> {
  await sink.record(event)
}

/**
 * Record `event` and wait for the sink for at most `timeoutMs`. Never rejects.
 *
 * @param sink - The host's sink.
 * @param event - The event to record.
 * @param timeoutMs - How long to wait for the sink.
 * @param logger - Where a lost record is reported.
 */
export async function deliver(
  sink: IQueueAdminAuditSink,
  event: QueueAdminAuditEvent,
  timeoutMs: number,
  logger: Logger
): Promise<void> {
  const wait = startWait(hand(sink, event), timeoutMs)
  try {
    const outcome = await wait.result
    if (outcome.state !== 'done') {
      writeLog(
        logger,
        'warn',
        logEvent(QUEUE_LOG_EVENTS.AUDIT_RECORD_LOST, 'An audit record was lost', {
          action: event.action,
          state: outcome.state
        })
      )
    }
  } finally {
    wait.release()
  }
}
