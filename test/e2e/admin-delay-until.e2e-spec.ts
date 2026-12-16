/**
 * @fileoverview Pins the BullMQ delayed-set score format the administration reads. A delayed job's
 * run-at time is not stored on the job: it is the high bits of its score in the delayed set, and
 * the three writers a host can drive — a delayed add, a retry with backoff and a changed delay —
 * must each come back as the time they were asked for. A BullMQ release that changes the format
 * fails here, not in a host.
 * @layer test/e2e
 */

import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { Module } from '@nestjs/common'
import type { INestApplicationContext } from '@nestjs/common'
import { BymaxQueueModule, QueueService, WorkerRegistry } from '@bymax-one/nest-queue'
import { BymaxQueueAdminModule, QueueInspectionService } from '@bymax-one/nest-queue/admin'
import { startRedisContainer, type RedisContainer } from './setup/testcontainers'

@Module({})
class RootModule {}

const QUEUES = ['delay-add', 'delay-retry', 'delay-change']
const HOUR_MS = 3_600_000

let redis: RedisContainer
let app: INestApplicationContext
let queues: QueueService
let inspection: QueueInspectionService

/** Poll `predicate` until it is truthy or the timeout elapses. */
async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const start = Date.now()
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs)
      throw new Error(`waitFor timed out after ${String(timeoutMs)}ms`)
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
  }
}

/** The run-at time the administration reports for a delayed job, in epoch milliseconds. */
async function delayUntilOf(queueName: string, jobId: string): Promise<number> {
  const found = await inspection.getJob(queueName, jobId)
  expect(found.state).toBe('delayed')
  expect(found.delayUntil).toBeDefined()
  return new Date(String(found.delayUntil)).getTime()
}

beforeAll(async () => {
  redis = await startRedisContainer()
  app = await NestFactory.createApplicationContext(
    {
      module: RootModule,
      imports: [
        BymaxQueueModule.forRoot({ connection: { url: redis.url } }),
        BymaxQueueAdminModule.forRoot({
          queues: QUEUES.map((name) => ({ name, label: name }))
        })
      ]
    },
    { logger: false }
  )
  queues = app.get(QueueService)
  inspection = app.get(QueueInspectionService)
}, 60_000)

afterAll(async () => {
  await app.close()
  await redis.stop()
})

describe('E2E — the run-at time of a delayed job', () => {
  it('is the time a delayed add was asked for, in the job detail and in a listed page', async () => {
    const job = await queues.enqueue('delay-add', 'later', {}, { delay: HOUR_MS })

    const runAt = await delayUntilOf('delay-add', String(job.id))
    const page = await inspection.listJobs('delay-add', { state: 'delayed' })

    expect(runAt).toBe(job.timestamp + HOUR_MS)
    expect(page.items.map((item) => item.delayUntil)).toStrictEqual([new Date(runAt).toISOString()])
  })

  it('is the failure time plus the backoff once a job was retried with a delay', async () => {
    let failedAt = 0
    app.get(WorkerRegistry).register({
      queueName: 'delay-retry',
      handler: () => {
        failedAt = Date.now()
        return Promise.reject(new Error('boom'))
      }
    })
    const job = await queues.enqueue(
      'delay-retry',
      'retry',
      {},
      { attempts: 2, backoff: { type: 'fixed', delay: HOUR_MS } }
    )
    await waitFor(
      async () => (await inspection.getJob('delay-retry', String(job.id))).state === 'delayed'
    )
    const settledAt = Date.now()

    const runAt = await delayUntilOf('delay-retry', String(job.id))

    expect(runAt).toBeGreaterThanOrEqual(failedAt + HOUR_MS)
    expect(runAt).toBeLessThanOrEqual(settledAt + HOUR_MS)
  })

  it('is the time the delay was changed to, not the one the job was added with', async () => {
    const job = await queues.enqueue('delay-change', 'moved', {}, { delay: HOUR_MS })
    const before = Date.now()
    await job.changeDelay(2 * HOUR_MS)
    const after = Date.now()

    const runAt = await delayUntilOf('delay-change', String(job.id))

    expect(runAt).toBeGreaterThanOrEqual(before + 2 * HOUR_MS)
    expect(runAt).toBeLessThanOrEqual(after + 2 * HOUR_MS)
  })
})
