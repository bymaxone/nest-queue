/**
 * @fileoverview The actions of the administration surface against a real Redis: a failed job comes
 * back and completes, a removal reports what it did, a job being processed is refused rather than
 * torn down, a queue pauses and resumes, and a name nobody declared opens nothing. It also pins
 * what the README says of the failed state — a job BullMQ gave up on lands in the failed set with
 * its attempts unspent, so `failed` already means "will not run again".
 * @layer test/e2e
 */

import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { Module } from '@nestjs/common'
import type { INestApplicationContext } from '@nestjs/common'
import { Queue, UnrecoverableError } from 'bullmq'
import type { QueueException } from '@bymax-one/nest-queue'
import { BymaxQueueModule, QueueService, WorkerRegistry } from '@bymax-one/nest-queue'
import {
  BymaxQueueAdminModule,
  QueueActionsService,
  QueueInspectionService
} from '@bymax-one/nest-queue/admin'
import type { QueueAdminAuditEvent } from '@bymax-one/nest-queue/admin'
import { startRedisContainer, type RedisContainer } from './setup/testcontainers'

@Module({})
class RootModule {}

const ACTOR = { actor: { id: 'ops-1' } }
const QUEUES = [
  'act-retry',
  'act-remove',
  'act-active',
  'act-pause',
  'act-exhausted',
  'act-bulk',
  'act-discard',
  'act-transient'
]

let redis: RedisContainer
let app: INestApplicationContext
let queues: QueueService
let inspection: QueueInspectionService
let actions: QueueActionsService
const audited: QueueAdminAuditEvent[] = []

/** Poll `predicate` until it is truthy or the timeout elapses. */
async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const start = Date.now()
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs)
      throw new Error(`waitFor timed out after ${String(timeoutMs)}ms`)
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
  }
}

/** The state the administration reports for a job. */
async function stateOf(queueName: string, jobId: string): Promise<string> {
  return (await inspection.getJob(queueName, jobId)).state
}

/** The code a rejected call carries. */
async function codeOf(run: Promise<unknown>): Promise<string> {
  try {
    await run
  } catch (err) {
    return ((err as QueueException).getResponse() as { error: { code: string } }).error.code
  }
  throw new Error('no failure')
}

beforeAll(async () => {
  redis = await startRedisContainer()
  app = await NestFactory.createApplicationContext(
    {
      module: RootModule,
      imports: [
        BymaxQueueModule.forRoot({ connection: { url: redis.url } }),
        BymaxQueueAdminModule.forRoot({
          audit: {
            record: (event): void => {
              audited.push(event)
            }
          },
          queues: [
            ...QUEUES.map((name) => ({ name, label: name, isActionable: true })),
            { name: 'act-readonly', label: 'read only' }
          ]
        })
      ]
    },
    { logger: false }
  )
  queues = app.get(QueueService)
  inspection = app.get(QueueInspectionService)
  actions = app.get(QueueActionsService)
}, 60_000)

afterAll(async () => {
  await app.close()
  await redis.stop()
})

describe('E2E — retryJob', () => {
  it('moves a failed job back to waiting, and a worker then completes it', async () => {
    let isBroken = true
    app.get(WorkerRegistry).register({
      queueName: 'act-retry',
      handler: () => (isBroken ? Promise.reject(new Error('boom')) : Promise.resolve('ok'))
    })
    const job = await queues.enqueue('act-retry', 'task', {})
    const id = String(job.id)
    await waitFor(async () => (await stateOf('act-retry', id)) === 'failed')
    isBroken = false

    await expect(actions.retryJob('act-retry', id, ACTOR)).resolves.toStrictEqual({
      id,
      state: 'waiting'
    })

    await waitFor(async () => (await stateOf('act-retry', id)) === 'completed')
  })

  it('refuses a job that is not failed and leaves it where it was', async () => {
    const job = await queues.enqueue('act-remove', 'task', {}, { delay: 3_600_000 })
    const id = String(job.id)

    expect(await codeOf(actions.retryJob('act-remove', id, ACTOR))).toBe('queue.invalid_job_state')
    expect(await stateOf('act-remove', id)).toBe('delayed')
  })

  it('answers a job that does not exist with a 404 code', async () => {
    expect(await codeOf(actions.retryJob('act-retry', 'nope', ACTOR))).toBe('queue.job_not_found')
  })
})

describe('E2E — removeJob', () => {
  it('removes a delayed job, then reports the same removal as missing', async () => {
    const job = await queues.enqueue('act-remove', 'task', {}, { delay: 3_600_000 })
    const id = String(job.id)
    expect(await stateOf('act-remove', id)).toBe('delayed')

    await expect(actions.removeJob('act-remove', id, ACTOR)).resolves.toStrictEqual({
      id,
      status: 'removed'
    })
    await expect(actions.removeJob('act-remove', id, ACTOR)).resolves.toStrictEqual({
      id,
      status: 'missing'
    })
    expect(await codeOf(inspection.getJob('act-remove', id))).toBe('queue.job_not_found')
  })

  it('removes a waiting job, then reports the same removal as missing', async () => {
    const job = await queues.enqueue('act-remove', 'task', {})
    const id = String(job.id)
    expect(await stateOf('act-remove', id)).toBe('waiting')

    await expect(actions.removeJob('act-remove', id, ACTOR)).resolves.toStrictEqual({
      id,
      status: 'removed'
    })
    await expect(actions.removeJob('act-remove', id, ACTOR)).resolves.toStrictEqual({
      id,
      status: 'missing'
    })
    expect(await codeOf(inspection.getJob('act-remove', id))).toBe('queue.job_not_found')
  })

  it('refuses a job that is being processed and does not touch it', async () => {
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    app.get(WorkerRegistry).register({ queueName: 'act-active', handler: () => held })
    const job = await queues.enqueue('act-active', 'task', {})
    const id = String(job.id)
    await waitFor(async () => (await stateOf('act-active', id)) === 'active')

    expect(await codeOf(actions.removeJob('act-active', id, ACTOR))).toBe('queue.invalid_job_state')
    expect(await stateOf('act-active', id)).toBe('active')

    release()
    await waitFor(async () => (await stateOf('act-active', id)) === 'completed')
  })
})

describe('E2E — pauseQueue and resumeQueue', () => {
  it('pause and resume a queue, each time reporting the state it was left in', async () => {
    await expect(actions.pauseQueue('act-pause', ACTOR)).resolves.toStrictEqual({
      name: 'act-pause',
      isPaused: true
    })
    expect((await inspection.getQueue('act-pause')).isPaused).toBe(true)
    await expect(actions.pauseQueue('act-pause', ACTOR)).resolves.toStrictEqual({
      name: 'act-pause',
      isPaused: true
    })

    await expect(actions.resumeQueue('act-pause', ACTOR)).resolves.toStrictEqual({
      name: 'act-pause',
      isPaused: false
    })
    expect((await inspection.getQueue('act-pause')).isPaused).toBe(false)
  })

  it('hands the audit sink one event per action, refusals included', async () => {
    audited.length = 0

    await actions.pauseQueue('act-pause', ACTOR)
    await actions.resumeQueue('act-pause', ACTOR)
    await codeOf(actions.pauseQueue('act-readonly', ACTOR))

    expect(audited.map((e) => [e.action, e.queueName, e.phase, e.errorCode])).toStrictEqual([
      ['pause', 'act-pause', 'completed', null],
      ['resume', 'act-pause', 'completed', null],
      ['pause', 'act-readonly', 'failed', 'queue.queue_not_actionable']
    ])
    expect(audited.every((e) => e.actor.id === 'ops-1')).toBe(true)
  })

  it('opens nothing for a name nobody declared', async () => {
    const before = queues.getCachedQueues().size

    expect(await codeOf(actions.pauseQueue('act-typo', ACTOR))).toBe('queue.queue_not_found')
    expect(await codeOf(actions.resumeQueue('act-typo', ACTOR))).toBe('queue.queue_not_found')

    expect(queues.getCachedQueues().size).toBe(before)
    expect(queues.getCachedQueues().has('act-typo')).toBe(false)
  })

  it('acts on a declared queue this process never opened, through a queue it closes again', async () => {
    const outside = new Queue('act-transient', { connection: { url: redis.url } })
    try {
      const job = await outside.add('task', {}, { priority: 5 })
      const id = String(job.id)
      const before = queues.getCachedQueues().size
      expect(await outside.getJobState(id)).toBe('prioritized')

      await actions.pauseQueue('act-transient', ACTOR)
      expect(await outside.isPaused()).toBe(true)
      await actions.resumeQueue('act-transient', ACTOR)
      expect(await outside.isPaused()).toBe(false)
      await expect(actions.removeJob('act-transient', id, ACTOR)).resolves.toMatchObject({
        status: 'removed'
      })

      expect(await outside.getJob(id)).toBeUndefined()
      expect(queues.getCachedQueues().size).toBe(before)
      expect(queues.getCachedQueues().has('act-transient')).toBe(false)
    } finally {
      await outside.close()
    }
  })

  it('refuses a queue declared without isActionable, and touches nothing', async () => {
    expect(await codeOf(actions.pauseQueue('act-readonly', ACTOR))).toBe(
      'queue.queue_not_actionable'
    )
    expect(queues.getCachedQueues().has('act-readonly')).toBe(false)
  })
})

describe('E2E — what the failed state means', () => {
  it('holds a job that will not run again even though attempts were left', async () => {
    app.get(WorkerRegistry).register({
      queueName: 'act-exhausted',
      handler: () => Promise.reject(new UnrecoverableError('never again'))
    })
    const job = await queues.enqueue('act-exhausted', 'task', {}, { attempts: 3 })
    const id = String(job.id)
    await waitFor(async () => (await stateOf('act-exhausted', id)) === 'failed')

    const detail = await inspection.getJob('act-exhausted', id)

    expect(detail.attemptsMade).toBe(1)
    expect(detail.attemptsMax).toBe(3)
    expect((await inspection.listJobs('act-exhausted', { state: 'failed' })).items).toHaveLength(1)
    expect((await inspection.listJobs('act-exhausted', { state: 'delayed' })).items).toHaveLength(0)
  })
})

/** Fail `count` jobs on `queueName` one after another, so their finish times differ; returns the ids oldest first. */
async function seedFailed(queueName: string, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let index = 0; index < count; index += 1) {
    const job = await queues.enqueue(queueName, 'task', { index }, { attempts: 1 })
    ids.push(String(job.id))
    await waitFor(async () => (await stateOf(queueName, String(job.id))) === 'failed')
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
  return ids
}

describe('E2E — requeueFailed', () => {
  it('counts a dry run the way a real run then counts it, moving the oldest jobs first', async () => {
    let isBroken = true
    app.get(WorkerRegistry).register({
      queueName: 'act-bulk',
      handler: () => (isBroken ? Promise.reject(new Error('boom')) : Promise.resolve('ok'))
    })
    const ids = await seedFailed('act-bulk', 5)
    isBroken = false

    const dry = await actions.requeueFailed('act-bulk', { limit: 3, isDryRun: true }, ACTOR)
    expect(await stateOf('act-bulk', ids[0] ?? '')).toBe('failed')
    const real = await actions.requeueFailed('act-bulk', { limit: 3 }, ACTOR)

    expect(dry).toStrictEqual({
      name: 'act-bulk',
      affectedCount: 3,
      remainingCount: 2,
      isComplete: false,
      isOutcomeKnown: true,
      isDryRun: true
    })
    expect(real).toStrictEqual({ ...dry, isDryRun: false })
    await waitFor(async () => (await stateOf('act-bulk', ids[2] ?? '')) === 'completed')
    expect(await stateOf('act-bulk', ids[3] ?? '')).toBe('failed')
    expect(await stateOf('act-bulk', ids[4] ?? '')).toBe('failed')
  })

  it('takes only the jobs older than the cutoff and finishes the set when it fits the limit', async () => {
    const cutoff = new Date(Date.now() + 60_000).toISOString()
    const none = await actions.requeueFailed('act-bulk', { olderThan: '2000-01-01' }, ACTOR)
    const rest = await actions.requeueFailed('act-bulk', { olderThan: cutoff }, ACTOR)

    expect(none).toMatchObject({ affectedCount: 0, remainingCount: 2, isComplete: true })
    expect(rest).toMatchObject({ affectedCount: 2, remainingCount: 0, isComplete: true })
  })

  it('refuses a limit above maxBulkSize and touches nothing', async () => {
    expect(await codeOf(actions.requeueFailed('act-bulk', { limit: 1001 }, ACTOR))).toBe(
      'queue.limit_exceeded'
    )
  })
})

describe('E2E — discardFailed', () => {
  it('removes the oldest failed jobs first and reports the rest', async () => {
    app.get(WorkerRegistry).register({
      queueName: 'act-discard',
      handler: () => Promise.reject(new Error('boom'))
    })
    const ids = await seedFailed('act-discard', 4)

    const dry = await actions.discardFailed('act-discard', { limit: 3, isDryRun: true }, ACTOR)
    const real = await actions.discardFailed('act-discard', { limit: 3 }, ACTOR)

    expect(dry).toMatchObject({ affectedCount: 3, remainingCount: 1, isComplete: false })
    expect(real).toMatchObject({ affectedCount: 3, remainingCount: 1, isComplete: false })
    expect((await inspection.getJob('act-discard', ids[3] ?? '')).state).toBe('failed')
    expect(await codeOf(inspection.getJob('act-discard', ids[0] ?? ''))).toBe('queue.job_not_found')
  })

  it('leaves jobs younger than the age alone', async () => {
    const result = await actions.discardFailed('act-discard', { olderThanMs: 3_600_000 }, ACTOR)

    expect(result).toMatchObject({ affectedCount: 0, remainingCount: 1, isComplete: true })
  })
})
