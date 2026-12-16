/**
 * @fileoverview Unit tests for the inspection service over a stand-in `QueueService`: the declared
 * list is the only way to a queue, nothing is opened for an undeclared name, and no job content is
 * ever returned.
 * @layer admin/services
 */

import type { QueueException } from '@bymax-one/nest-queue'
import type { ConnectionResolver, QueueService, WorkerRegistry } from '@bymax-one/nest-queue'
import { resolveAdminOptions } from '../config/resolve-admin-options'
import type { BymaxQueueAdminModuleOptions } from '../interfaces/admin-module-options.interface'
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

/** A stand-in job; every content field holds a marker. */
function job(id: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: String(id),
    name: 'send',
    attemptsMade: 3,
    timestamp: 1000 + id,
    failedReason: 'boom',
    stacktrace: ['Error: boom\n at x'],
    progress: 0,
    data: { email: 'MARKER_DATA' },
    returnvalue: 'MARKER_RETURN',
    opts: { attempts: 3, metadata: 'MARKER_OPTS' },
    getState: jest.fn().mockResolvedValue('failed'),
    ...extra
  }
}

/** The fixtures a service is built over, and the service. */
function build(
  options: Partial<BymaxQueueAdminModuleOptions> = {},
  module: Record<string, unknown> = {}
): {
  service: QueueInspectionService
  queues: Record<
    'getJobCounts' | 'isPaused' | 'getJob' | 'getJobs' | 'getJobSchedulers' | 'getOrCreateQueue',
    jest.Mock
  >
  workers: { getAll: jest.Mock }
  connection: { getMode: jest.Mock }
} {
  const queues = {
    getJobCounts: jest.fn().mockResolvedValue(COUNTS),
    isPaused: jest.fn().mockResolvedValue(false),
    getJob: jest.fn().mockResolvedValue(job(1)),
    getJobs: jest.fn().mockResolvedValue([]),
    getJobSchedulers: jest.fn().mockResolvedValue([]),
    getOrCreateQueue: jest.fn()
  }
  const workers = { getAll: jest.fn().mockReturnValue(new Map()) }
  const connection = { getMode: jest.fn().mockReturnValue('mode-b-owned') }
  const resolved = resolveAdminOptions({
    queues: [
      { name: 'email', label: 'E-mail' },
      { name: 'sms', label: 'SMS' }
    ],
    ...options
  })
  const moduleOptions = {
    prefix: 'bull',
    defaultJobOptions: { attempts: 3, removeOnFail: 100 },
    flows: { enabled: true },
    metrics: { enabled: false },
    enqueueTimeoutMs: 5000,
    ...module
  }
  const service = new QueueInspectionService(
    resolved,
    queues as unknown as QueueService,
    workers as unknown as WorkerRegistry,
    connection as unknown as ConnectionResolver,
    moduleOptions
  )
  return { service, queues, workers, connection }
}

/** The code and status a rejected call carries. */
async function failure(run: Promise<unknown>): Promise<{ code: string; status: number }> {
  try {
    await run
  } catch (err) {
    const exception = err as QueueException
    const { error } = exception.getResponse() as { error: { code: string } }
    return { code: error.code, status: exception.getStatus() }
  }
  throw new Error('no failure')
}

describe('describeConfig', () => {
  it('lists every bound, the queues and the module facts, and nothing secret', () => {
    const { service } = build({}, { connection: { url: 'redis://user:SECRET@host' } })

    const config = service.describeConfig()

    expect(config).toStrictEqual({
      prefix: 'bull',
      connectionMode: 'mode-b-owned',
      isFlowsEnabled: true,
      isMetricsEnabled: false,
      maxPageSize: 100,
      defaultPageSize: 25,
      maxOffset: 10_000,
      maxFieldLength: 2000,
      maxStackFrames: 50,
      maxStackTraces: 3,
      timeoutMs: 5000,
      maxPayloadKeys: 50,
      queues: [
        { name: 'email', label: 'E-mail' },
        { name: 'sms', label: 'SMS' }
      ]
    })
    expect(JSON.stringify(config)).not.toContain('SECRET')
  })

  it('reports the deadline the options gave', () => {
    expect(build({ timeoutMs: 1234 }).service.describeConfig().timeoutMs).toBe(1234)
  })
})

describe('a name that was not declared', () => {
  it.each(['getQueue', 'listJobs', 'getJob', 'listSchedulers'] as const)(
    'is %s: not found, and no queue is opened or read',
    async (method) => {
      const { service, queues } = build()

      const call = (service[method] as (...args: unknown[]) => Promise<unknown>).bind(service)

      expect(await failure(call('ghost', { state: 'failed' }))).toStrictEqual({
        code: 'queue.queue_not_found',
        status: 404
      })
      const calls = Object.values(queues).map((fn) => fn.mock.calls.length)
      expect(calls.reduce((sum, count) => sum + count, 0)).toBe(0)
    }
  )

  it.each([undefined, 7, 'constructor', '__proto__'])('is refused when it is %p', async (name) => {
    const { service } = build()

    expect((await failure(service.getQueue(name as string))).code).toBe('queue.queue_not_found')
  })
})

describe('getQueue and listQueues', () => {
  it('reports the counts, the pause state and the policy of a queue', async () => {
    const { service, workers } = build()
    workers.getAll.mockReturnValue(
      new Map([['email', { opts: { concurrency: 4 }, isRunning: (): boolean => true }]])
    )

    const overview = await service.getQueue('email')

    expect(overview).toMatchObject({
      name: 'email',
      label: 'E-mail',
      counts: COUNTS,
      isPaused: false,
      status: 'ok',
      localWorkers: [{ concurrency: 4, isRunning: true }],
      defaultJobPolicy: {
        attempts: 3,
        removeOnComplete: { kind: 'keep-all' },
        removeOnFail: { kind: 'bounded', maxCount: 100, maxAgeSeconds: null }
      }
    })
    expect(new Date(overview.collectedAt).toISOString()).toBe(overview.collectedAt)
  })

  it('reports a worker with no concurrency setting as running one job at a time', async () => {
    const { service, workers } = build()
    workers.getAll.mockReturnValue(
      new Map([['email', { opts: {}, isRunning: (): boolean => false }]])
    )

    expect((await service.getQueue('email')).localWorkers).toStrictEqual([
      { concurrency: 1, isRunning: false }
    ])
  })

  it('reports no local worker when this process runs none', async () => {
    expect((await build().service.getQueue('email')).localWorkers).toStrictEqual([])
  })

  it('fails getQueue when Redis cannot be read', async () => {
    const { service, queues } = build()
    queues.getJobCounts.mockRejectedValue(new Error('down'))

    expect((await failure(service.getQueue('email'))).code).toBe('queue.connection_timeout')
  })

  it('lists every declared queue in order', async () => {
    const { service } = build()

    const list = await service.listQueues()

    expect(list.map((queue) => [queue.name, queue.status])).toStrictEqual([
      ['email', 'ok'],
      ['sms', 'ok']
    ])
  })

  it('reports a queue that cannot be read as unavailable and keeps the others', async () => {
    const { service, queues } = build()
    queues.isPaused.mockImplementation((name: string) =>
      name === 'email' ? Promise.reject(new Error('down')) : Promise.resolve(true)
    )

    const list = await service.listQueues()

    expect(list[0]).toMatchObject({ status: 'unavailable', counts: null, isPaused: null })
    expect(list[1]).toMatchObject({ status: 'ok', isPaused: true })
  })

  it('reports the queues the deadline cut off as unavailable', async () => {
    const { service, queues } = build({ timeoutMs: 30 })
    queues.getJobCounts.mockImplementation(
      async (name: string) =>
        new Promise((resolve) => {
          if (name === 'email') resolve(COUNTS)
        })
    )

    const list = await service.listQueues()

    expect(list.map((queue) => queue.status)).toStrictEqual(['ok', 'unavailable'])
  })

  it('starts no read after the deadline passed', async () => {
    const names = ['a', 'b', 'c', 'd', 'e']
    const { service, queues } = build({
      timeoutMs: 20,
      queues: names.map((name) => ({ name, label: name }))
    })
    queues.getJobCounts.mockImplementation(async (name: string) => {
      if (name !== 'a') return new Promise(() => undefined)
      await new Promise<void>((resolve) => setTimeout(resolve, 60))
      return COUNTS
    })

    const list = await service.listQueues()
    await new Promise<void>((resolve) => setTimeout(resolve, 80))

    expect(list.map((queue) => queue.status)).toStrictEqual(Array(5).fill('unavailable'))
    expect(queues.getJobCounts).not.toHaveBeenCalledWith('e')
  })

  it('reads at most four queues at once', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f']
    const { service, queues } = build({ queues: names.map((name) => ({ name, label: name })) })
    let inFlight = 0
    let peak = 0
    queues.getJobCounts.mockImplementation(async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise<void>((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      return COUNTS
    })

    await service.listQueues()

    expect(peak).toBe(4)
  })
})

/** A cursor the page handed back; an empty text when it handed none, which the next read refuses. */
function cursorOf(cursor: string | null | undefined): string {
  return cursor ?? ''
}

/** The jobs a stand-in read returns for the ids given. */
function jobsOf(...ids: number[]): Record<string, unknown>[] {
  return ids.map((id) => job(id))
}

describe('listJobs', () => {
  it('lists the newest page of a state and hands back a cursor', async () => {
    const { service, queues } = build()
    queues.getJobs.mockResolvedValue(jobsOf(1, 2))

    const page = await service.listJobs('email', { state: 'failed', limit: 2 })

    expect(queues.getJobs).toHaveBeenCalledWith('email', 'failed', 0, 1)
    expect(page.items.map((item) => item.id)).toStrictEqual(['1', '2'])
    expect(page.items[0]).toMatchObject({ state: 'failed', failedReason: 'boom' })
    expect(page.nextCursor).toEqual(expect.any(String))
  })

  it('follows the cursor to the next page and ends with none', async () => {
    const { service, queues } = build()
    queues.getJobs.mockResolvedValue(jobsOf(1))
    const first = await service.listJobs('email', { state: 'failed', limit: 50 })

    const second = await service.listJobs('email', {
      state: 'failed',
      limit: 50,
      cursor: cursorOf(first.nextCursor)
    })

    expect(queues.getJobs).toHaveBeenLastCalledWith('email', 'failed', 50, 59)
    expect(second.nextCursor).toBeNull()
  })

  it('uses the default page size when no limit is given', async () => {
    const { service, queues } = build()

    await service.listJobs('email', { state: 'failed' })

    expect(queues.getJobs).toHaveBeenCalledWith('email', 'failed', 0, 24)
  })

  it('reads the oldest first from the far end of the state', async () => {
    const { service, queues } = build()
    queues.getJobs.mockResolvedValue(jobsOf(3, 2, 1))

    const page = await service.listJobs('email', { state: 'failed', limit: 3, order: 'oldest' })

    expect(queues.getJobs).toHaveBeenCalledWith('email', 'failed', 57, 59)
    expect(page.items.map((item) => item.id)).toStrictEqual(['1', '2', '3'])
  })

  it('clips the last window of the oldest order to the start of the list', async () => {
    const { service, queues } = build()
    const first = await service.listJobs('email', { state: 'failed', limit: 50, order: 'oldest' })

    await service.listJobs('email', {
      state: 'failed',
      limit: 50,
      order: 'oldest',
      cursor: cursorOf(first.nextCursor)
    })

    expect(queues.getJobs).toHaveBeenLastCalledWith('email', 'failed', 0, 9)
  })

  it('returns an empty page, without a read, when the state is empty', async () => {
    const { service, queues } = build()

    const page = await service.listJobs('email', { state: 'delayed', order: 'oldest' })

    expect(page).toStrictEqual({ items: [], nextCursor: null })
    expect(queues.getJobs).not.toHaveBeenCalled()
  })

  it('has no next cursor when the next page would start past the deepest offset', async () => {
    const { service, queues } = build()
    queues.getJobCounts.mockResolvedValue({ ...COUNTS, failed: 50_000 })
    const deep = await service.listJobs('email', { state: 'failed', limit: 100 })
    let cursor = deep.nextCursor
    for (let i = 0; i < 99; i += 1) {
      cursor = (
        await service.listJobs('email', { state: 'failed', limit: 100, cursor: cursorOf(cursor) })
      ).nextCursor
    }

    expect(cursor).not.toBeNull()
    expect(
      (await service.listJobs('email', { state: 'failed', limit: 100, cursor: cursorOf(cursor) }))
        .nextCursor
    ).toBeNull()
  })

  it.each([
    ['a state that is missing', { limit: 5 }, 'queue.invalid_query'],
    ['a limit of zero', { state: 'failed', limit: 0 }, 'queue.invalid_query'],
    ['a limit above the ceiling', { state: 'failed', limit: 101 }, 'queue.limit_exceeded'],
    ['an order that is unknown', { state: 'failed', order: 'x' }, 'queue.invalid_query'],
    ['a cursor that is not one', { state: 'failed', cursor: 'abc' }, 'queue.invalid_query']
  ])('refuses %s', async (_name, params, code) => {
    const { service, queues } = build()

    expect(await failure(service.listJobs('email', params as never))).toStrictEqual({
      code,
      status: 400
    })
    expect(queues.getJobs).not.toHaveBeenCalled()
  })

  it('refuses a cursor that was issued for another queue, state or order', async () => {
    const { service } = build()
    const issued = await service.listJobs('email', { state: 'failed', limit: 5 })
    const cursor = cursorOf(issued.nextCursor)

    const results = [
      await failure(service.listJobs('sms', { state: 'failed', limit: 5, cursor })),
      await failure(service.listJobs('email', { state: 'completed', limit: 5, cursor })),
      await failure(
        service.listJobs('email', { state: 'failed', limit: 5, cursor, order: 'oldest' })
      )
    ]

    expect(results.map((result) => result.code)).toStrictEqual(Array(3).fill('queue.invalid_query'))
  })

  it('lists a state BullMQ reads that the public status type does not name', async () => {
    const { service, queues } = build()

    queues.getJobCounts.mockResolvedValue({ ...COUNTS, paused: 3 })

    await service.listJobs('email', { state: 'paused' })

    expect(queues.getJobs).toHaveBeenCalledWith('email', 'paused', 0, 2)
  })

  it('never returns a job payload, option, return value or log', async () => {
    const { service, queues } = build()
    queues.getJobs.mockResolvedValue(jobsOf(1, 2, 3))

    const page = await service.listJobs('email', { state: 'failed', limit: 3 })

    expect(JSON.stringify(page)).not.toContain('MARKER')
  })
})

describe('getJob', () => {
  it('describes the job and its payload without returning either', async () => {
    const { service } = build()

    const found = await service.getJob('email', '1')

    expect(found).toMatchObject({
      id: '1',
      state: 'failed',
      payload: { keyNames: ['email'], isKeyListTruncated: false },
      stackTraces: [['Error: boom', ' at x']]
    })
    expect(JSON.stringify(found)).not.toContain('MARKER')
  })

  it('reports a state BullMQ cannot name as unknown', async () => {
    const { service, queues } = build()
    queues.getJob.mockResolvedValue(job(1, { getState: jest.fn().mockResolvedValue('gone') }))

    expect((await service.getJob('email', '1')).state).toBe('unknown')
  })

  it('reports a job that does not exist as not found', async () => {
    const { service, queues } = build()
    queues.getJob.mockResolvedValue(null)

    expect(await failure(service.getJob('email', '9'))).toStrictEqual({
      code: 'queue.job_not_found',
      status: 404
    })
  })

  it('reports a failed state read as unavailable, without its text', async () => {
    const { service, queues } = build()
    queues.getJob.mockResolvedValue(
      job(1, { getState: jest.fn().mockRejectedValue(new Error('x')) })
    )

    expect((await failure(service.getJob('email', '1'))).code).toBe('queue.connection_timeout')
  })

  it.each([undefined, 7, '', 'x'.repeat(256)])('refuses the job id %p', async (id) => {
    const { service, queues } = build()

    expect(await failure(service.getJob('email', id as string))).toStrictEqual({
      code: 'queue.invalid_query',
      status: 400
    })
    expect(queues.getJob).not.toHaveBeenCalled()
  })

  /** An ill-formed id is a bad request like every other refused input, not a configuration fault. */
  it('refuses a job id holding a lone surrogate as an invalid query', async () => {
    const { service, queues } = build()

    expect(await failure(service.getJob('email', 'a\uD800b'))).toMatchObject({
      code: 'queue.invalid_query',
      status: 400
    })
    expect(queues.getJob).not.toHaveBeenCalled()
  })
})

/** A stand-in scheduler. */
function scheduler(id: string): Record<string, unknown> {
  return {
    key: id,
    id,
    name: 'report',
    pattern: '* * * * *',
    next: 5000,
    template: { data: { secret: 'MARKER_TEMPLATE' } }
  }
}

describe('listSchedulers', () => {
  it('lists the schedulers with the last run found among the finished jobs', async () => {
    const { service, queues } = build()
    queues.getJobSchedulers.mockResolvedValue([scheduler('a'), scheduler('b')])
    queues.getJobs.mockImplementation((_queue: string, state: string) =>
      Promise.resolve(
        state === 'completed'
          ? [
              job(1, { repeatJobKey: 'a', finishedOn: 100 }),
              job(2, { repeatJobKey: 'a', finishedOn: 300 }),
              job(3, { finishedOn: 400 }),
              job(4, { repeatJobKey: 'b' })
            ]
          : [
              job(5, { repeatJobKey: 'a', finishedOn: 200 }),
              job(6, { repeatJobKey: 'b', finishedOn: 150 })
            ]
      )
    )

    const page = await service.listSchedulers('email', { limit: 10 })

    expect(queues.getJobSchedulers).toHaveBeenCalledWith('email', 0, 9, true)
    expect(page.items.map((item) => [item.id, item.lastRunAt, item.lastRunState])).toStrictEqual([
      ['a', new Date(300).toISOString(), 'completed'],
      ['b', new Date(150).toISOString(), 'failed']
    ])
    expect(page.nextCursor).toBeNull()
    expect(JSON.stringify(page)).not.toContain('MARKER')
  })

  it('names a scheduler by its key when it has no id', async () => {
    const { service, queues } = build()
    queues.getJobSchedulers.mockResolvedValue([{ key: 'by-key', name: 'tick', every: 1000 }])

    const page = await service.listSchedulers('email')

    expect(page.items[0]?.id).toBe('by-key')
  })

  it('reads no finished jobs when there is no scheduler', async () => {
    const { service, queues } = build()

    const page = await service.listSchedulers('email')

    expect(page).toStrictEqual({ items: [], nextCursor: null })
    expect(queues.getJobs).not.toHaveBeenCalled()
  })

  it('hands back a cursor after a full page and follows it', async () => {
    const { service, queues } = build()
    queues.getJobSchedulers.mockResolvedValue([scheduler('a'), scheduler('b')])
    const first = await service.listSchedulers('email', { limit: 2 })

    await service.listSchedulers('email', { limit: 2, cursor: cursorOf(first.nextCursor) })

    expect(queues.getJobSchedulers).toHaveBeenLastCalledWith('email', 2, 3, true)
  })

  it('has no cursor past the deepest offset', async () => {
    const { service, queues } = build()
    queues.getJobSchedulers.mockResolvedValue([scheduler('a')])
    let cursor = (await service.listSchedulers('email', { limit: 1 })).nextCursor
    for (let i = 0; i < 10_000; i += 1) {
      cursor = (await service.listSchedulers('email', { limit: 1, cursor: cursorOf(cursor) }))
        .nextCursor
    }

    expect(cursor).toBeNull()
  })

  it('refuses a cursor of the job list', async () => {
    const { service } = build()
    const issued = await service.listJobs('email', { state: 'failed', limit: 5 })

    expect(
      (await failure(service.listSchedulers('email', { cursor: cursorOf(issued.nextCursor) }))).code
    ).toBe('queue.invalid_query')
  })
})
