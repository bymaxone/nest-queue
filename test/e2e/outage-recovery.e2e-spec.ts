/**
 * @fileoverview A worker after an outage that refused its connections, against a real Redis: it
 * processes the next job and the application closes without spending the drain budget. `ioredis`
 * 6.0.0 under `bullmq` 6.0.7 to 6.3.2 does neither.
 * @layer test/e2e
 */

import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { BymaxQueueModule, QueueService, WorkerRegistry } from '@bymax-one/nest-queue'
import { startRefusingProxy } from './fixtures/refusing-proxy'
import { startRedisContainer, type RedisContainer } from './setup/testcontainers'

/** How long the proxy refuses connections. */
const OUTAGE_MS = 9_000

/** The drain budget of the application under test. */
const DRAIN_TIMEOUT_MS = 5_000

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/** Poll `predicate` until it holds or `timeoutMs` elapses, and say whether it held. */
async function holdsWithin(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs
  while (!predicate() && Date.now() < end) await sleep(50)
  return predicate()
}

/** Enqueue, retrying while the producer is still reconnecting and refuses at once. */
async function enqueueOnceAccepted(queues: QueueService, name: string): Promise<void> {
  const end = Date.now() + 15_000
  for (;;) {
    try {
      await queues.enqueue('outage', name, {})
      return
    } catch (error) {
      if (Date.now() > end) throw error
      await sleep(100)
    }
  }
}

@Module({})
class OutageRootModule {}

let redis: RedisContainer

beforeAll(async () => {
  redis = await startRedisContainer()
}, 60_000)

afterAll(async () => {
  await redis.stop()
})

describe('E2E — a worker after Redis refused its connections', () => {
  it('processes the next job and closes within the drain budget', async () => {
    const proxy = await startRefusingProxy(redis.url)
    const app = await NestFactory.createApplicationContext(
      {
        module: OutageRootModule,
        imports: [
          BymaxQueueModule.forRootAsync({
            useFactory: () => ({
              connection: { url: proxy.url },
              shutdown: { drainTimeoutMs: DRAIN_TIMEOUT_MS }
            })
          })
        ]
      },
      { logger: false }
    )
    try {
      const processed: string[] = []
      app.get(WorkerRegistry).register({
        queueName: 'outage',
        handler: (job) => {
          processed.push(job.name)
          return Promise.resolve('ok')
        }
      })
      const queues = app.get(QueueService)
      await queues.enqueue('outage', 'before', {})
      expect(await holdsWithin(() => processed.includes('before'), 10_000)).toBe(true)
      await sleep(500)

      proxy.cut()
      await sleep(OUTAGE_MS)
      await proxy.restore()
      await enqueueOnceAccepted(queues, 'after')
      const ran = await holdsWithin(() => processed.includes('after'), 15_000)

      const closing = Date.now()
      await app.close()
      const closeMs = Date.now() - closing

      expect(ran).toBe(true)
      expect(closeMs).toBeLessThan(DRAIN_TIMEOUT_MS)
    } finally {
      await app.close()
      proxy.cut()
    }
  }, 90_000)
})
