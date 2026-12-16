/**
 * @fileoverview Pins which text fields of a job and of a scheduler the projections cut. Every
 * string a producer can influence is planted with a long marker; the paths that come back shorter
 * are the cut ones, and the rest are returned as stored. A field added to either projection fails
 * here until it is classified, and the README row for `maxFieldLength` has to name what is cut.
 * @layer admin/utils
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Job, JobSchedulerJson } from 'bullmq'
import { detail } from './project-job'
import type { ProjectionLimits } from './project-job'
import { summarizeScheduler } from './project-scheduler'

const LONG = 'L'.repeat(500)

const limits: ProjectionLimits = {
  maxFieldLength: 20,
  maxStackFrames: 5,
  maxStackTraces: 5,
  maxPayloadKeys: 5,
  prefix: 'bull'
}

/** The paths of every planted string in `value` that came back shorter than the marker. */
function shortened(value: unknown, path = ''): string[] {
  if (typeof value === 'string')
    return /^L+$/u.test(value) && value.length < LONG.length ? [path] : []
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, child]) =>
    shortened(child, path === '' ? key : `${path}.${key}`)
  )
}

/** The paths of every string in `value` that holds the marker whole. */
function whole(value: unknown, path = ''): string[] {
  if (typeof value === 'string') return value === LONG || value.includes(LONG) ? [path] : []
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, child]) =>
    whole(child, path === '' ? key : `${path}.${key}`)
  )
}

/** A job with the marker in every string a producer or a handler can set. */
function plantedJob(): Job {
  return {
    id: LONG,
    name: LONG,
    attemptsMade: 1,
    timestamp: 1_000_000,
    failedReason: LONG,
    stacktrace: [LONG],
    repeatJobKey: LONG,
    parent: { id: LONG, queueKey: `bull:${LONG}` },
    progress: 1,
    data: { [LONG]: 1 },
    opts: { backoff: { type: LONG, delay: 5 } }
  } as unknown as Job
}

describe('the text fields the projections cut', () => {
  it('cuts the job name, the failure text, each stack line and each payload key name', () => {
    expect(shortened(detail(plantedJob(), 'failed', limits)).sort()).toEqual([
      'failedReason',
      'name',
      'payload.keyNames.0',
      'stackTraces.0.0'
    ])
  })

  it('returns the lookup keys, the parent and the backoff type as stored', () => {
    expect(whole(detail(plantedJob(), 'failed', limits)).sort()).toEqual([
      'backoff.type',
      'id',
      'parent.id',
      'parent.queueName',
      'schedulerId'
    ])
  })

  it('cuts the scheduler job name and returns the id, pattern and timezone as stored', () => {
    const scheduler = {
      key: LONG,
      name: LONG,
      pattern: LONG,
      tz: LONG
    } as unknown as JobSchedulerJson
    const out = summarizeScheduler(scheduler, undefined, limits.maxFieldLength)
    expect(shortened(out)).toEqual(['jobName'])
    expect(whole(out).sort()).toEqual(['id', 'pattern', 'tz'])
  })

  it('has a README row that names the fields it cuts and no other', () => {
    const readme = readFileSync(join(__dirname, '../../../README.md'), 'utf8')
    const row = readme.split('\n').find((line) => line.startsWith('| `maxFieldLength`'))
    const meaning = row?.split('|')[3]?.trim()
    expect(meaning).toBe(
      'Characters kept of `failedReason`, of one stack line and of a job or scheduler job name; control characters become spaces'
    )
  })
})
