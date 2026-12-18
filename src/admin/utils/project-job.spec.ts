/**
 * @fileoverview Unit tests for the projection of a BullMQ job. Marker strings planted in every
 * place a job holds content show that none of it reaches a result.
 * @layer admin/utils
 */

import type { Job } from 'bullmq'
import { boundStacks, describePayload, detail, stateOf, summarize, withRunAt } from './project-job'
import type { ProjectionLimits } from './project-job'

const limits: ProjectionLimits = {
  maxFieldLength: 20,
  maxStackFrames: 2,
  maxStackTraces: 2,
  maxPayloadKeys: 2,
  prefix: 'bull'
}

/** A job with every content field planted with a marker. */
function jobWith(extra: Record<string, unknown> = {}): Job {
  return {
    id: '7',
    name: 'send',
    attemptsMade: 1,
    timestamp: 1_000_000,
    processedOn: 1_001_000,
    finishedOn: 1_002_000,
    failedReason: 'boom',
    stacktrace: ['Error: one\n at a\n at b', 'Error: two\n at c'],
    progress: 40,
    data: { email: 'MARKER_DATA', other: 1, third: 2 },
    returnvalue: 'MARKER_RETURN',
    opts: { attempts: 3, backoff: 200, priority: 2, delay: 500, metadata: 'MARKER_OPTS' },
    ...extra
  } as unknown as Job
}

describe('stateOf', () => {
  it.each([
    'waiting',
    'active',
    'delayed',
    'prioritized',
    'waiting-children',
    'completed',
    'failed',
    'paused'
  ])('names the state %s as itself', (state) => {
    expect(stateOf(state)).toBe(state)
  })

  it('names the states it knows and reports the rest as unknown', () => {
    expect([stateOf('failed'), stateOf('waiting-children'), stateOf('mystery')]).toStrictEqual([
      'failed',
      'waiting-children',
      'unknown'
    ])
  })
})

describe('summarize', () => {
  it('projects the metadata of a job', () => {
    expect(summarize(jobWith(), 'failed', limits)).toStrictEqual({
      id: '7',
      name: 'send',
      state: 'failed',
      attemptsMade: 1,
      attemptsMax: 3,
      createdAt: new Date(1_000_000).toISOString(),
      processedAt: new Date(1_001_000).toISOString(),
      finishedAt: new Date(1_002_000).toISOString(),
      failedReason: 'boom',
      isFailedReasonTruncated: false,
      priority: 2,
      schedulerId: null
    })
  })

  it('reports when a job has not run and has no options set', () => {
    const job = jobWith({
      processedOn: undefined,
      finishedOn: Number.NaN,
      failedReason: undefined,
      opts: {}
    })

    const summary = summarize(job, 'waiting', limits)

    expect(summary).toMatchObject({
      attemptsMax: 1,
      processedAt: null,
      finishedAt: null,
      failedReason: null,
      isFailedReasonTruncated: false,
      priority: null
    })
  })

  it('cuts a long reason, replaces control characters and says so', () => {
    const job = jobWith({ failedReason: `line one\nline two ${'x'.repeat(40)}` })

    const summary = summarize(job, 'failed', limits)

    expect(summary.failedReason).toBe('line one line two xx')
    expect(summary.isFailedReasonTruncated).toBe(true)
  })

  it('cuts a long job name and replaces its control characters', () => {
    const job = jobWith({ name: `send\nmail ${'x'.repeat(40)}` })

    expect(summarize(job, 'waiting', limits).name).toBe('send mail xxxxxxxxxx')
  })

  it('cuts the name a job detail carries as well', () => {
    const job = jobWith({ name: `send\r\n${'y'.repeat(40)}` })

    expect(detail(job, 'waiting', limits).name).toBe(`send  ${'y'.repeat(14)}`)
  })

  it('reports an empty reason as none', () => {
    expect(summarize(jobWith({ failedReason: '' }), 'failed', limits).failedReason).toBeNull()
  })

  it('keeps a reason of nothing but control characters as the spaces that replace them', () => {
    expect(summarize(jobWith({ failedReason: '\n\t' }), 'failed', limits).failedReason).toBe('  ')
  })

  it('reports which scheduler made a job', () => {
    const summary = summarize(jobWith({ repeatJobKey: 'nightly' }), 'delayed', limits)

    expect(summary.schedulerId).toBe('nightly')
  })

  it('adds no due time of its own: only the delayed set knows it', () => {
    for (const state of ['delayed', 'waiting'] as const) {
      expect(Object.keys(summarize(jobWith({}), state, limits))).not.toContain('delayUntil')
    }
  })

  it('carries the due time it is given, as ISO 8601', () => {
    const summary = summarize(jobWith({}), 'delayed', limits)

    expect(withRunAt(summary, 1_700_000_000_000).delayUntil).toBe('2023-11-14T22:13:20.000Z')
  })

  it.each([
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    8.64e15 + 1,
    -8.64e15 - 1,
    1e16
  ])('leaves the summary as it was when the due time is %s', (runAt) => {
    const summary = summarize(jobWith({}), 'delayed', limits)

    expect(withRunAt(summary, runAt)).toBe(summary)
  })

  it('reports a due time at the very edge of the range a Date can hold', () => {
    const summary = summarize(jobWith({}), 'delayed', limits)

    expect(withRunAt(summary, 8.64e15).delayUntil).toBe('+275760-09-13T00:00:00.000Z')
    expect(withRunAt(summary, -8.64e15).delayUntil).toBe('-271821-04-20T00:00:00.000Z')
  })

  it('treats a priority of zero as none', () => {
    const job = jobWith({ opts: { priority: 0 } })

    expect(summarize(job, 'waiting', limits).priority).toBeNull()
  })

  it('carries none of the content a job holds', () => {
    const text = JSON.stringify([
      summarize(jobWith(), 'failed', limits),
      detail(jobWith(), 'failed', limits)
    ])

    expect(text).not.toContain('MARKER')
  })
})

describe('describePayload', () => {
  it('does not call a list of exactly the allowed keys cut', () => {
    expect(describePayload({ a: 1, b: 2 }, 2)).toMatchObject({ isKeyListTruncated: false })
  })

  it('reports the size and the key names, never a value', () => {
    expect(describePayload({ a: 'MARKER_VALUE', b: 1 }, 5)).toStrictEqual({
      sizeBytes: Buffer.byteLength('{"a":"MARKER_VALUE","b":1}'),
      keyNames: ['a', 'b'],
      isKeyListTruncated: false
    })
  })

  it('cuts the list of names and long names', () => {
    const result = describePayload({ first: 1, ['k'.repeat(100)]: 2, third: 3 }, 2)

    expect(result?.keyNames).toStrictEqual(['first', 'k'.repeat(64)])
    expect(result?.isKeyListTruncated).toBe(true)
  })

  it('reports no names when none are allowed', () => {
    expect(describePayload({ a: 1 }, 0)).toMatchObject({ keyNames: [], isKeyListTruncated: true })
  })

  it.each([
    ['an array', [1, 2]],
    ['a string', 'text'],
    ['null', null]
  ])('measures %s and names no key', (_name, data) => {
    expect(describePayload(data, 5)).toMatchObject({ keyNames: [], isKeyListTruncated: false })
  })

  it('measures the bytes of text that is not ASCII', () => {
    expect(describePayload('é', 5)?.sizeBytes).toBe(4)
  })

  it.each([
    ['undefined', undefined],
    ['a function', (): number => 1]
  ])('reports no description for %s, which has no JSON form', (_name, data) => {
    expect(describePayload(data, 5)).toBeNull()
  })

  it('reports no description for a value that cannot be serialised', () => {
    expect(describePayload({ big: BigInt(1) }, 5)).toBeNull()
  })
})

describe('boundStacks', () => {
  it('leaves the list it was given as it was', () => {
    const traces = ['old', 'new']

    boundStacks(traces, limits)

    expect(traces).toStrictEqual(['old', 'new'])
  })

  it('does not call a trace of exactly the allowed frames cut', () => {
    expect(boundStacks(['1\n2'], limits)).toStrictEqual({
      traces: [['1', '2']],
      isTruncated: false
    })
  })

  it('reports none for a job that has none', () => {
    expect(boundStacks(null, limits)).toStrictEqual({ traces: [], isTruncated: false })
    expect(boundStacks(undefined, limits)).toStrictEqual({ traces: [], isTruncated: false })
  })

  it('returns the newest trace first', () => {
    expect(boundStacks(['old', 'new'], limits)).toStrictEqual({
      traces: [['new'], ['old']],
      isTruncated: false
    })
  })

  it('drops the oldest traces beyond the bound', () => {
    expect(boundStacks(['a', 'b', 'c'], limits)).toStrictEqual({
      traces: [['c'], ['b']],
      isTruncated: true
    })
  })

  it('cuts the lines of a trace beyond the bound', () => {
    expect(boundStacks(['1\n2\n3'], limits)).toStrictEqual({
      traces: [['1', '2']],
      isTruncated: true
    })
  })

  it('cuts a long line', () => {
    expect(boundStacks(['x'.repeat(30)], limits)).toStrictEqual({
      traces: [['x'.repeat(20)]],
      isTruncated: true
    })
  })
})

describe('detail', () => {
  it('adds the stacks, the progress, the backoff and the payload description', () => {
    const result = detail(jobWith(), 'failed', limits)

    expect(result).toMatchObject({
      stackTraces: [
        ['Error: two', ' at c'],
        ['Error: one', ' at a']
      ],
      isStackTruncated: true,
      progress: 40,
      parent: null,
      backoff: { delayMs: 200 },
      payload: { keyNames: ['email', 'other'], isKeyListTruncated: true }
    })
  })

  it('carries the retry delay of a backoff and never its type, which a host names freely', () => {
    const job = jobWith({ opts: { backoff: { type: 'my-strategy', delay: 700 } } })

    expect(detail(job, 'failed', limits).backoff).toStrictEqual({ delayMs: 700 })
  })

  it('reports no backoff, no progress number and no stacks', () => {
    const job = jobWith({ progress: { step: 1 }, stacktrace: null, opts: {} })

    expect(detail(job, 'waiting', limits)).toMatchObject({
      backoff: null,
      progress: null,
      stackTraces: []
    })
  })

  it('names the queue of a parent out of its key', () => {
    const job = jobWith({ parent: { id: 'p1', queueKey: 'bull:flows' } })

    expect(detail(job, 'waiting-children', limits).parent).toStrictEqual({
      queueName: 'flows',
      id: 'p1'
    })
  })

  it('keeps a parent key that does not start with the prefix', () => {
    const job = jobWith({ parent: { id: 'p1', queueKey: 'other:flows' } })

    expect(detail(job, 'waiting', limits).parent?.queueName).toBe('other:flows')
  })

  it('reports no parent when its id is unknown', () => {
    expect(
      detail(jobWith({ parent: { queueKey: 'bull:flows' } }), 'waiting', limits).parent
    ).toBeNull()
  })
})
