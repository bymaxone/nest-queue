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
import { UnrecoverableError } from 'bullmq'
import type { QueueException } from '@bymax-one/nest-queue'
import { BymaxQueueModule, QueueService, WorkerRegistry } from '@bymax-one/nest-queue'
import {
  BymaxQueueAdminModule,
  QueueActionsService,
  QueueInspectionService
} from '@bymax-one/nest-queue/admin'
import { startRedisContainer, type RedisContainer } from './setup/testcontainers'

@Module({})
class RootModule {}

const ACTOR = { actor: { id: 'ops-1' } }
const QUEUES = ['act-retry', 'act-remove', 'act-active', 'act-pause', 'act-exhausted']

let redis: RedisContainer
let app: INestApplicationContext
let queues: QueueService
let inspection: QueueInspectionService
let actions: QueueActionsService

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

  it('opens nothing for a name nobody declared', async () => {
    const before = queues.getCachedQueues().size

    expect(await codeOf(actions.pauseQueue('act-typo', ACTOR))).toBe('queue.queue_not_found')
    expect(await codeOf(actions.resumeQueue('act-typo', ACTOR))).toBe('queue.queue_not_found')

    expect(queues.getCachedQueues().size).toBe(before)
    expect(queues.getCachedQueues().has('act-typo')).toBe(false)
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
