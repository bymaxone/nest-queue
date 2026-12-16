/**
 * @fileoverview Unit tests for the time a delayed job is due, as the inspection service reports it:
 * one read for a whole page, by id, only for the delayed state, and added to the summary and the
 * detail of each job that has one.
 * @layer admin/services
 */

import type { ConnectionResolver, QueueService, WorkerRegistry } from '@bymax-one/nest-queue'
import { resolveAdminOptions } from '../config/resolve-admin-options'
import { QueueInspectionService } from './queue-inspection.service'

const COUNTS = {
  waiting: 0,
  active: 0,
  delayed: 3,
  prioritized: 0,
  'waiting-children': 0,
  completed: 0,
  failed: 1,
  paused: 0
}

/** A stand-in job in `state`. */
function job(id: number, state: string): Record<string, unknown> {
  return {
    id: String(id),
    name: 'send',
    attemptsMade: 0,
    timestamp: 1000 + id,
    failedReason: undefined,
    stacktrace: [],
    progress: 0,
    data: {},
    opts: {},
    getState: jest.fn().mockResolvedValue(state)
  }
}

/** A service over a stand-in `QueueService` that answers for `email`. */
function build(): {
  service: QueueInspectionService
  queues: Record<'getJobCounts' | 'getJob' | 'getJobs' | 'getDelayedRunAt', jest.Mock>
} {
  const queues = {
    getJobCounts: jest.fn().mockResolvedValue(COUNTS),
    getJob: jest.fn().mockResolvedValue(job(1, 'failed')),
    getJobs: jest.fn().mockResolvedValue([]),
    getDelayedRunAt: jest.fn().mockResolvedValue(new Map())
  }
  const service = new QueueInspectionService(
    resolveAdminOptions({ queues: [{ name: 'email', label: 'E-mail' }] }),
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

describe('the due time of a delayed job', () => {
  it('is read once for a whole page, by id, and added to each job that has one', async () => {
    const { service, queues } = build()
    queues.getJobs.mockResolvedValue([job(1, 'delayed'), job(2, 'delayed'), job(3, 'delayed')])
    queues.getDelayedRunAt.mockResolvedValue(
      new Map([
        ['1', 1_700_000_000_000],
        ['3', 1_700_000_060_000]
      ])
    )

    const page = await service.listJobs('email', { state: 'delayed', limit: 10 })

    expect(queues.getDelayedRunAt).toHaveBeenCalledTimes(1)
    expect(queues.getDelayedRunAt).toHaveBeenCalledWith('email', ['1', '2', '3'])
    expect(page.items.map((item) => item.delayUntil)).toStrictEqual([
      '2023-11-14T22:13:20.000Z',
      undefined,
      '2023-11-14T22:14:20.000Z'
    ])
  })

  it('is not read for a state that is not delayed', async () => {
    const { service, queues } = build()
    queues.getJobs.mockResolvedValue([job(1, 'failed')])

    await service.listJobs('email', { state: 'failed', limit: 10 })

    expect(queues.getDelayedRunAt).not.toHaveBeenCalled()
  })

  it('is added to the detail of a delayed job', async () => {
    const { service, queues } = build()
    queues.getJob.mockResolvedValue(job(7, 'delayed'))
    queues.getDelayedRunAt.mockResolvedValue(new Map([['7', 1_700_000_000_000]]))

    const read = await service.getJob('email', '7')

    expect(queues.getDelayedRunAt).toHaveBeenCalledWith('email', ['7'])
    expect(read.delayUntil).toBe('2023-11-14T22:13:20.000Z')
  })

  it('is not read for a job that is not delayed', async () => {
    const { service, queues } = build()

    const read = await service.getJob('email', '1')

    expect(queues.getDelayedRunAt).not.toHaveBeenCalled()
    expect(read).not.toHaveProperty('delayUntil')
  })
})
