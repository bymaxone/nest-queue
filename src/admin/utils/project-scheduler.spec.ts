/**
 * @fileoverview Unit tests for the scheduler projection: the template is never read.
 * @layer admin/utils
 */

import type { JobSchedulerJson } from 'bullmq'
import { summarizeScheduler } from './project-scheduler'

describe('summarizeScheduler', () => {
  it('projects a cron scheduler with its last run', () => {
    const scheduler: JobSchedulerJson = {
      key: 'k',
      id: 'nightly',
      name: 'report',
      pattern: '0 3 * * *',
      tz: 'UTC',
      next: 2000,
      iterationCount: 4,
      limit: 10,
      endDate: 9000,
      template: { data: { secret: 'MARKER_TEMPLATE' }, opts: { attempts: 99 } }
    }

    const summary = summarizeScheduler(scheduler, { at: 1000, state: 'failed' }, 2000)

    expect(summary).toStrictEqual({
      id: 'nightly',
      jobName: 'report',
      pattern: '0 3 * * *',
      everyMs: null,
      tz: 'UTC',
      nextRunAt: new Date(2000).toISOString(),
      lastRunAt: new Date(1000).toISOString(),
      lastRunState: 'failed',
      iterationCount: 4,
      limit: 10,
      endsAt: new Date(9000).toISOString()
    })
    expect(JSON.stringify(summary)).not.toMatch(/MARKER|99/)
  })

  it('projects an interval scheduler that has not run, falling back to its key', () => {
    expect(
      summarizeScheduler({ key: 'k', name: 'tick', every: 5000 }, undefined, 2000)
    ).toStrictEqual({
      id: 'k',
      jobName: 'tick',
      pattern: null,
      everyMs: 5000,
      tz: null,
      nextRunAt: null,
      lastRunAt: null,
      lastRunState: null,
      iterationCount: null,
      limit: null,
      endsAt: null
    })
  })

  it('cuts a long job name and replaces its control characters', () => {
    const summary = summarizeScheduler(
      { key: 'k', name: `tick\nnow ${'z'.repeat(40)}`, every: 5000 },
      undefined,
      12
    )

    expect(summary.jobName).toBe('tick now zzz')
  })
})
