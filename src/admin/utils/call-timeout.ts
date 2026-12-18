/**
 * @fileoverview The deadline of one admin call: the module's own write bound, or a longer one the
 * host chose. A shorter one is refused at boot, so the admin never answers 503 for a write the
 * library can still carry out.
 * @layer admin/utils
 */

import { HttpStatus } from '@nestjs/common'
import { QUEUE_ERROR_CODES, QueueException } from '@bymax-one/nest-queue'

/**
 * Resolve the deadline of an admin call.
 *
 * @param timeoutMs - The admin option, when the host gave one.
 * @param enqueueTimeoutMs - The module's bound on one write.
 * @returns `timeoutMs`, or `enqueueTimeoutMs` when none was given.
 * @throws {QueueException} `ADMIN_TIMEOUT_TOO_SHORT` (500) when `timeoutMs` is below `enqueueTimeoutMs`.
 */
export function callTimeout(timeoutMs: number | undefined, enqueueTimeoutMs: number): number {
  if (timeoutMs === undefined) return enqueueTimeoutMs
  if (timeoutMs < enqueueTimeoutMs) {
    throw new QueueException(
      QUEUE_ERROR_CODES.ADMIN_TIMEOUT_TOO_SHORT,
      HttpStatus.INTERNAL_SERVER_ERROR,
      { timeoutMs, enqueueTimeoutMs }
    )
  }
  return timeoutMs
}
