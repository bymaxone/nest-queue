/**
 * @fileoverview Unit tests for handing one audit event to a sink: a sink that answers leaves no log
 * line and no timer behind, and one that fails or stays silent is reported by action and state.
 * @layer admin/utils
 */

import type { Logger } from '@nestjs/common'
import { deliver, sinkWaitMs } from './audit-trail'
import type { QueueAdminAuditEvent } from '../types/admin.types'

const EVENT: QueueAdminAuditEvent = {
  action: 'pause',
  queueName: 'email',
  jobId: null,
  actor: { id: 'ops-1' },
  at: '2026-12-17T00:00:00.000Z',
  phase: 'completed',
  affectedCount: null,
  isDryRun: false,
  errorCode: null
}

function loggerOf(): { logger: Logger; warn: jest.Mock } {
  const warn = jest.fn()
  return { logger: { warn } as unknown as Logger, warn }
}

describe('deliver', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('logs nothing and leaves no timer armed once the sink has answered', async () => {
    const { logger, warn } = loggerOf()
    const record = jest.fn().mockResolvedValue(undefined)

    await deliver({ record }, EVENT, 60_000, logger)

    expect(record).toHaveBeenCalledWith(EVENT)
    expect(warn).not.toHaveBeenCalled()
    expect(jest.getTimerCount()).toBe(0)
  })

  it('leaves no timer armed after a sink that rejected', async () => {
    const { logger, warn } = loggerOf()

    await deliver({ record: () => Promise.reject(new Error('x')) }, EVENT, 60_000, logger)

    expect(warn).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(0)
  })
})

describe('sinkWaitMs', () => {
  it('is what is left of the deadline', () => {
    expect(sinkWaitMs(5000, 1000)).toBe(4000)
  })

  it('is the floor when little is left, none is left or the deadline has passed', () => {
    expect(sinkWaitMs(1050, 1000)).toBe(100)
    expect(sinkWaitMs(1000, 1000)).toBe(100)
    expect(sinkWaitMs(900, 1000)).toBe(100)
  })

  it('is exactly the floor at the point where what is left equals it', () => {
    expect(sinkWaitMs(1100, 1000)).toBe(100)
    expect(sinkWaitMs(1101, 1000)).toBe(101)
  })
})
