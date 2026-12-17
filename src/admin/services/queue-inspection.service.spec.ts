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
import { MAX_OFFSET, SCHEDULER_SCAN_WINDOW } from '../constants/admin-defaults'
import { decodeCursor } from '../utils/cursor'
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

/** A stand-in `QueueService` that holds a queue for each declared name, with the module defaults. */
function queueStand(): Record<
  | 'getJobCounts'
  | 'isPaused'
  | 'getJob'
  | 'getJobs'
  | 'getJobSchedulers'
  | 'getOrCreateQueue'
  | 'getCachedQueues',
  jest.Mock
> {
  const held = { defaultJobOptions: { attempts: 3, removeOnFail: 100 } }
  return {
    getJobCounts: jest.fn().mockResolvedValue(COUNTS),
    isPaused: jest.fn().mockResolvedValue(false),
    getJob: jest.fn().mockResolvedValue(job(1)),
    getJobs: jest.fn().mockResolvedValue([]),
    getJobSchedulers: jest.fn().mockResolvedValue([]),
    getOrCreateQueue: jest.fn(),
    getCachedQueues: jest.fn().mockReturnValue(
      new Map([
        ['email', held],
        ['sms', held]
      ])
    )
  }
}

/** The fixtures a service is built over, and the service. */
function build(
  options: Partial<BymaxQueueAdminModuleOptions> = {},
  module: Record<string, unknown> = {}
): {
  service: QueueInspectionService
  queues: ReturnType<typeof queueStand>
  workers: { getAll: jest.Mock }
  connection: { getMode: jest.Mock }
} {
  const queues = queueStand()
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
    flows: { enabled: true },
    metrics: { enabled: false },
    enqueueTimeoutMs: Math.min(5000, options.timeoutMs ?? 5000),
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
      isAuditConfigured: false,
      maxPayloadKeys: 50,
      queues: [
        { name: 'email', label: 'E-mail', isActionable: false },
        { name: 'sms', label: 'SMS', isActionable: false }
      ]
    })
    expect(JSON.stringify(config)).not.toContain('SECRET')
  })

  it('says whether an audit sink is bound', () => {
    expect(build({ audit: { record: () => undefined } }).service.describeConfig()).toMatchObject({
      isAuditConfigured: true
    })
  })

  it('is refused at boot with a timeout below the module write bound', () => {
    let thrown: unknown
    try {
      build({ timeoutMs: 100 }, { enqueueTimeoutMs: 5000 })
    } catch (err) {
      thrown = err
    }

    expect((thrown as QueueException).getResponse()).toMatchObject({
      error: { code: 'queue.admin_timeout_too_short' }
    })
  })

  it('reports the deadline the options gave', () => {
    expect(build({ timeoutMs: 1234 }).service.describeConfig().timeoutMs).toBe(1234)
  })
})

/** The details a rejected call carries in its response envelope. */
async function detailsOf(run: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await run
  } catch (err) {
    const { error } = (err as QueueException).getResponse() as {
      error: { details: Record<string, unknown> }
    }
    return error.details
  }
  throw new Error('no failure')
}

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
      isActionable: false,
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

  it('does not start the pause read of a queue the deadline already answered as unavailable', async () => {
    const { service, queues } = build({ timeoutMs: 20 })
    queues.getJobCounts.mockImplementation(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 60))
      return COUNTS
    })

    const code = (await failure(service.getQueue('email'))).code
    await new Promise<void>((resolve) => setTimeout(resolve, 100))

    expect(code).toBe('queue.connection_timeout')
    expect(queues.isPaused).not.toHaveBeenCalled()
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

  it('starts no read of a queue it had not begun once the deadline passed', async () => {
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

  it('does not start the pause read of a queue whose count answered after the deadline', async () => {
    const { service, queues } = build({
      timeoutMs: 20,
      queues: [{ name: 'a', label: 'a' }]
    })
    queues.getJobCounts.mockImplementation(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 60))
      return COUNTS
    })

    const list = await service.listQueues()
    await new Promise<void>((resolve) => setTimeout(resolve, 100))

    expect(list.map((queue) => queue.status)).toStrictEqual(['unavailable'])
    expect(queues.isPaused).not.toHaveBeenCalled()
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

  it('reports a job that left between the lookup and the state read as not found', async () => {
    const { service, queues } = build()
    queues.getJob.mockResolvedValue(job(1, { getState: jest.fn().mockResolvedValue('unknown') }))

    expect(await failure(service.getJob('email', '1'))).toStrictEqual({
      code: 'queue.job_not_found',
      status: 404
    })
    expect(await detailsOf(service.getJob('email', '1'))).toStrictEqual({ queueName: 'email' })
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

describe('what a refusal and an unavailable read name', () => {
  it('names the call that could not be read', async () => {
    const { service, queues } = build()
    queues.getJobCounts.mockRejectedValue(new Error('down'))
    queues.getJob.mockRejectedValue(new Error('down'))
    queues.getJobSchedulers.mockRejectedValue(new Error('down'))

    expect(await detailsOf(service.getQueue('email'))).toMatchObject({ operation: 'getQueue' })
    expect(await detailsOf(service.listJobs('email', { state: 'failed' }))).toMatchObject({
      operation: 'listJobs'
    })
    expect(await detailsOf(service.getJob('email', '1'))).toMatchObject({ operation: 'getJob' })
    expect(await detailsOf(service.listSchedulers('email'))).toMatchObject({
      operation: 'listSchedulers'
    })
  })

  it('names the id parameter for a job id that was refused', async () => {
    const { service } = build()

    expect(await detailsOf(service.getJob('email', ''))).toStrictEqual({ reason: 'jobId' })
  })

  it('names the queue for a job that was not found', async () => {
    const { service, queues } = build()
    queues.getJob.mockResolvedValue(null)

    expect(await detailsOf(service.getJob('email', '9'))).toStrictEqual({ queueName: 'email' })
  })

  it('accepts a job id of exactly the longest length', async () => {
    const { service, queues } = build()

    await service.getJob('email', 'x'.repeat(255))

    expect(queues.getJob).toHaveBeenCalledWith('email', 'x'.repeat(255))
  })
})

describe('the limits a projection is read under', () => {
  it('cuts a field at maxFieldLength', async () => {
    const { service, queues } = build({ maxFieldLength: 3 })
    queues.getJobs.mockResolvedValue([job(1, { failedReason: 'abcdef' })])

    const page = await service.listJobs('email', { state: 'failed' })

    expect(page.items[0]).toMatchObject({ failedReason: 'abc', isFailedReasonTruncated: true })
  })

  it('keeps the stack frames, traces and payload keys the options allow', async () => {
    const { service } = build({ maxStackFrames: 1, maxStackTraces: 1, maxPayloadKeys: 1 })

    const detail = await service.getJob('email', '1')

    expect(detail.stackTraces).toHaveLength(1)
    expect(detail.payload?.keyNames.length).toBeLessThanOrEqual(1)
  })

  it('reads a flow parent out of the key under the module prefix', async () => {
    const { service, queues } = build({}, { prefix: 'acme' })
    queues.getJob.mockResolvedValue(job(1, { parent: { id: 'p1', queueKey: 'acme:billing' } }))

    expect((await service.getJob('email', '1')).parent).toStrictEqual({
      queueName: 'billing',
      id: 'p1'
    })
  })
})

describe('the pages of a state and of the schedulers', () => {
  it('has no next cursor when the page ends exactly at the last job', async () => {
    const { service } = build()

    const page = await service.listJobs('email', { state: 'failed', limit: 60 })

    expect(page.nextCursor).toBeNull()
  })

  it('leaves the list the read returned as it was when it reads the oldest first', async () => {
    const { service, queues } = build()
    const jobs = jobsOf(3, 2, 1)
    queues.getJobs.mockResolvedValue(jobs)

    await service.listJobs('email', { state: 'failed', limit: 3, order: 'oldest' })

    expect(jobs.map((item) => item.id)).toStrictEqual(['3', '2', '1'])
  })

  it('issues the cursor of the schedulers of one queue, in the soonest order', async () => {
    const { service, queues } = build()
    queues.getJobSchedulers.mockResolvedValue([scheduler('a')])
    const page = await service.listSchedulers('email', { limit: 1 })
    const scope = { queue: 'email', list: 'schedulers', order: 'soonest' }

    expect(decodeCursor(cursorOf(page.nextCursor), scope, MAX_OFFSET)).toBe(1)
    expect(
      await detailsOf(service.listSchedulers('sms', { cursor: cursorOf(page.nextCursor) }))
    ).toStrictEqual({ reason: 'cursor' })
  })

  it('looks for the last run of a scheduler by its id, not its key', async () => {
    const { service, queues } = build()
    queues.getJobSchedulers.mockResolvedValue([{ ...scheduler('a'), key: 'a:key' }])
    queues.getJobs.mockImplementation((_queue: string, state: string) =>
      Promise.resolve(state === 'completed' ? [job(1, { repeatJobKey: 'a', finishedOn: 5 })] : [])
    )

    const page = await service.listSchedulers('email')

    expect(page.items[0]?.lastRunAt).toBe(new Date(5).toISOString())
  })

  it('looks at the newest finished jobs, as many as the scan window', async () => {
    const { service, queues } = build()
    queues.getJobSchedulers.mockResolvedValue([scheduler('a')])

    await service.listSchedulers('email')

    expect(queues.getJobs).toHaveBeenCalledWith('email', 'completed', 0, SCHEDULER_SCAN_WINDOW - 1)
    expect(queues.getJobs).toHaveBeenCalledWith('email', 'failed', 0, SCHEDULER_SCAN_WINDOW - 1)
  })

  it('counts a run that finished at time zero, and keeps the first of two that tie', async () => {
    const { service, queues } = build()
    queues.getJobSchedulers.mockResolvedValue([scheduler('a'), scheduler('b'), scheduler('c')])
    queues.getJobs.mockImplementation((_queue: string, state: string) =>
      Promise.resolve(
        state === 'completed'
          ? [
              job(1, { repeatJobKey: 'a', finishedOn: 0 }),
              job(2, { repeatJobKey: 'b', finishedOn: 100 }),
              job(3, { repeatJobKey: 'c' })
            ]
          : [job(4, { repeatJobKey: 'b', finishedOn: 100 })]
      )
    )

    const page = await service.listSchedulers('email')

    expect(page.items.map((item) => [item.id, item.lastRunAt, item.lastRunState])).toStrictEqual([
      ['a', new Date(0).toISOString(), 'completed'],
      ['b', new Date(100).toISOString(), 'completed'],
      ['c', null, null]
    ])
  })
})
