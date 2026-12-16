/**
 * @fileoverview Unit tests for what the inspection service reports in a queue overview: the default
 * job policy of the queue this process holds, and the overview of a queue that did not answer.
 * @layer admin/services
 */

import type { ConnectionResolver, QueueService, WorkerRegistry } from '@bymax-one/nest-queue'
import { resolveAdminOptions } from '../config/resolve-admin-options'
import { QueueInspectionService } from './queue-inspection.service'

const COUNTS = {
  waiting: 5,
  active: 1,
  delayed: 0,
  prioritized: 0,
  'waiting-children': 0,
  completed: 7,
  failed: 60,
  paused: 0
}

/** A service over a stand-in `QueueService` that holds a queue for `email` and `sms`. */
function build(): {
  service: QueueInspectionService
  queues: Record<'getJobCounts' | 'isPaused' | 'getOrCreateQueue' | 'getCachedQueues', jest.Mock>
} {
  const held = { defaultJobOptions: { attempts: 3, removeOnFail: 100 } }
  const queues = {
    getJobCounts: jest.fn().mockResolvedValue(COUNTS),
    isPaused: jest.fn().mockResolvedValue(false),
    getOrCreateQueue: jest.fn(),
    getCachedQueues: jest.fn().mockReturnValue(
      new Map([
        ['email', held],
        ['sms', held]
      ])
    )
  }
  const resolved = resolveAdminOptions({
    queues: [
      { name: 'email', label: 'E-mail' },
      { name: 'sms', label: 'SMS' }
    ]
  })
  const service = new QueueInspectionService(
    resolved,
    queues as unknown as QueueService,
    { getAll: jest.fn().mockReturnValue(new Map()) } as unknown as WorkerRegistry,
    { getMode: jest.fn().mockReturnValue('mode-b-owned') } as unknown as ConnectionResolver,
    {
      prefix: 'bull',
      flows: { enabled: true },
      metrics: { enabled: false },
      enqueueTimeoutMs: 5000
    }
  )
  return { service, queues }
}

describe('the default job policy of a queue', () => {
  it('is the policy of the queue this process holds, override included', async () => {
    const { service, queues } = build()
    queues.getCachedQueues.mockReturnValue(
      new Map([
        ['email', { defaultJobOptions: { attempts: 8, removeOnFail: true } }],
        ['sms', { defaultJobOptions: { attempts: 3, removeOnFail: 100 } }]
      ])
    )

    const list = await service.listQueues()

    expect(list[0]?.defaultJobPolicy).toMatchObject({
      attempts: 8,
      removeOnFail: { kind: 'remove' }
    })
    expect(list[1]?.defaultJobPolicy).toMatchObject({
      attempts: 3,
      removeOnFail: { kind: 'bounded', maxCount: 100 }
    })
  })

  it('is null for a queue this process does not hold, and reads nothing to create it', async () => {
    const { service, queues } = build()
    queues.getCachedQueues.mockReturnValue(new Map())

    const overview = await service.getQueue('email')

    expect(overview.status).toBe('ok')
    expect(overview.defaultJobPolicy).toBeNull()
    expect(queues.getOrCreateQueue).not.toHaveBeenCalled()
  })

  it('is null in the overview of a queue that could not be read', async () => {
    const { service, queues } = build()
    queues.getJobCounts.mockRejectedValue(new Error('down'))

    const list = await service.listQueues()

    expect(list.map((queue) => [queue.status, queue.defaultJobPolicy])).toStrictEqual([
      ['unavailable', null],
      ['unavailable', null]
    ])
  })
})

describe('a queue that could not be read for the overview', () => {
  it('has no local worker and no counts', async () => {
    const { service, queues } = build()
    queues.getJobCounts.mockRejectedValue(new Error('down'))

    const list = await service.listQueues()

    expect(list[0]).toMatchObject({ status: 'unavailable', counts: null, localWorkers: [] })
  })

  it('leaves no timer armed once the list is read', async () => {
    jest.useFakeTimers()
    try {
      const { service } = build()

      await service.listQueues()

      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })
})
