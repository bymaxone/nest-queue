/**
 * @fileoverview Counts, against a real Redis, the jobs BullMQ fails without running the processor:
 * one that stalled more often than `maxStalledCount` allows, one started more often than
 * `maxStartedAttempts` allows, and a flow parent whose child failed with `failParentOnFailure`. Each
 * is a `failed` in `bymax_queue_jobs_total` and no sample of the duration histogram, which times a
 * processor. Each row uses its own queue, so its counts are its own.
 * @layer test/e2e
 */

import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { Module } from '@nestjs/common'
import type { INestApplicationContext } from '@nestjs/common'
import { DelayedError, Worker } from 'bullmq'
import { Registry } from 'prom-client'
import {
  BymaxQueueModule,
  FlowService,
  MetricsService,
  QueueObserverRegistry,
  QueueService,
  WorkerRegistry
} from '@bymax-one/nest-queue'
import { QueueMetricsContributor } from '@bymax-one/nest-queue/observability'
import { startRedisContainer, type RedisContainer } from './setup/testcontainers'

@Module({})
class RootModule {}

let redis: RedisContainer
let app: INestApplicationContext
const registry = new Registry()

/** The value of one sample of the scrape, 0 when it has none. */
async function sample(line: string): Promise<number> {
  const found = (await registry.metrics()).split('\n').find((one) => one.startsWith(`${line} `))
  return found === undefined ? 0 : Number(found.slice(line.length + 1))
}

const failedCount = (queue: string): Promise<number> =>
  sample(`bymax_queue_jobs_total{queue="${queue}",outcome="failed"}`)

const timedCount = (queue: string): Promise<number> =>
  sample(`bymax_queue_job_duration_seconds_count{queue="${queue}"}`)

/** Poll `predicate` until it is truthy or the timeout elapses. */
async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs)
      throw new Error(`waitFor timed out after ${String(timeoutMs)}ms`)
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
  }
}

/** Give a count that follows the `failed` event time to show. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 500))

beforeAll(async () => {
  redis = await startRedisContainer()
  app = await NestFactory.createApplicationContext(
    {
      module: RootModule,
      imports: [
        BymaxQueueModule.forRoot({ connection: { url: redis.url }, flows: { enabled: true } })
      ]
    },
    { logger: false }
  )
  new QueueMetricsContributor(
    app.get(QueueObserverRegistry),
    app.get(MetricsService)
  ).registerMetrics(registry)
}, 60_000)

afterAll(async () => {
  await app.close()
  await redis.stop()
})

describe('E2E — a job BullMQ fails without running the processor is counted', () => {
  it('counts a job that stalled more often than maxStalledCount allows', async () => {
    await app.get(QueueService).enqueue('stalled-out', 'job', {})
    // A consumer that takes the job and goes away leaves it active with a lock that expires.
    const gone = new Worker('stalled-out', null, {
      connection: { url: redis.url, maxRetriesPerRequest: null },
      lockDuration: 100,
      skipStalledCheck: true
    })
    await gone.getNextJob('gone')
    await gone.close(true)
    let runs = 0
    const failures: string[] = []
    const worker = app.get(WorkerRegistry).register({
      queueName: 'stalled-out',
      handler: () => {
        runs += 1
        return Promise.resolve()
      },
      options: { stalledInterval: 1000, maxStalledCount: 0 }
    })
    worker.on('failed', (_job, error) => failures.push(error.message))

    await waitFor(() => failures.length === 1)
    await settle()

    expect(failures).toEqual(['job stalled more than allowable limit'])
    expect(runs).toBe(0)
    expect(await failedCount('stalled-out')).toBe(1)
    expect(await timedCount('stalled-out')).toBe(0)
  })

  it('counts a job started more often than maxStartedAttempts allows', async () => {
    let runs = 0
    const failures: string[] = []
    const worker = app.get(WorkerRegistry).register({
      queueName: 'started-out',
      handler: async (job) => {
        runs += 1
        await job.moveToDelayed(Date.now() + 20, job.token)
        throw new DelayedError()
      }
    })
    // BullMQ's option, which the library's `WorkerOptions` does not list.
    worker.opts.maxStartedAttempts = 1
    worker.on('failed', (_job, error) => failures.push(error.message))

    await app.get(QueueService).enqueue('started-out', 'job', {})
    await waitFor(() => failures.length === 1)
    await settle()

    expect(failures).toEqual(['job started more than allowable limit'])
    expect(runs).toBe(1)
    expect(await failedCount('started-out')).toBe(1)
    expect(await timedCount('started-out')).toBe(0)
  })

  it('counts a flow parent failed by a child with failParentOnFailure', async () => {
    let parentRuns = 0
    // An observer that knows nothing of the unrun hook hears the attempts it always did.
    const finished: string[] = []
    const remove = app.get(QueueObserverRegistry).register({
      jobFinished: ({ queue, outcome }) => finished.push(`${queue}:${outcome}`)
    })
    const failures: string[] = []
    const parent = app.get(WorkerRegistry).register({
      queueName: 'flow-parent',
      handler: () => {
        parentRuns += 1
        return Promise.resolve()
      }
    })
    parent.on('failed', (_job, error) => failures.push(error.message))
    app.get(WorkerRegistry).register({
      queueName: 'flow-child',
      handler: () => Promise.reject(new Error('boom'))
    })

    await app.get(FlowService).add({
      name: 'root',
      queueName: 'flow-parent',
      children: [{ name: 'leaf', queueName: 'flow-child', opts: { failParentOnFailure: true } }]
    })
    await waitFor(() => failures.length === 1)
    await settle()

    expect(parentRuns).toBe(0)
    expect(await failedCount('flow-parent')).toBe(1)
    expect(await timedCount('flow-parent')).toBe(0)
    expect(await failedCount('flow-child')).toBe(1)
    expect(await timedCount('flow-child')).toBe(1)
    expect(finished).toEqual(['flow-child:failed'])
    remove()
  })
})
