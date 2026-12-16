/**
 * @fileoverview Reads on a queue the process does not hold, against a real Redis: each read leaves
 * the cache as it found it, the per-queue overrides a caller gives afterwards are in force, closing
 * the queue opened for the read does not quit the shared client or leave a listener on it, and a
 * job a read returned can still be removed.
 * @layer test/e2e
 */

import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { Module } from '@nestjs/common'
import type { INestApplicationContext } from '@nestjs/common'
import { BymaxQueueModule, ConnectionResolver, QueueService } from '@bymax-one/nest-queue'
import { startRedisContainer, type RedisContainer } from './setup/testcontainers'

@Module({})
class RootModule {}

let redis: RedisContainer
let app: INestApplicationContext
let queues: QueueService
let client: ReturnType<ConnectionResolver['getClient']>

beforeAll(async () => {
  redis = await startRedisContainer()
  app = await NestFactory.createApplicationContext(
    {
      module: RootModule,
      imports: [BymaxQueueModule.forRoot({ connection: { url: redis.url } })]
    },
    { logger: false }
  )
  queues = app.get(QueueService)
  client = app.get(ConnectionResolver).getClient()
}, 60_000)

afterAll(async () => {
  await app.close()
  await redis.stop()
})

const READS: readonly (readonly [string, (name: string) => Promise<unknown>])[] = [
  ['isPaused', (name): Promise<unknown> => queues.isPaused(name)],
  ['getJobCounts', (name): Promise<unknown> => queues.getJobCounts(name)],
  ['getJob', (name): Promise<unknown> => queues.getJob(name, 'absent')],
  ['getJobs', (name): Promise<unknown> => queues.getJobs(name, 'waiting', 0, 10)],
  ['getMetrics', (name): Promise<unknown> => queues.getMetrics(name)],
  ['getJobSchedulers', (name): Promise<unknown> => queues.getJobSchedulers(name)]
]

describe('E2E — a read on a queue the process does not hold', () => {
  it.each(READS)('%s caches nothing and leaves the later override in force', async (op, read) => {
    const name = `transient-${op}`
    const before = queues.getCachedQueues().size

    await read(name)
    expect(queues.getCachedQueues().size).toBe(before)

    const queue = queues.getOrCreateQueue(name, { defaultJobOptions: { attempts: 8 } })
    expect(queue.defaultJobOptions.attempts).toBe(8)
  })

  it('keeps the shared client open and leaves no listener on it', async () => {
    const listeners = client.listenerCount('error')

    for (const [, read] of READS) await read('transient-shared')

    expect(client.listenerCount('error')).toBe(listeners)
    expect(client.status).toBe('ready')
    await expect(queues.enqueue('transient-other', 'n', {})).resolves.toBeDefined()
    expect(await queues.getJobCounts('transient-other')).toMatchObject({ waiting: 1 })
  })

  it('returns a job that can still be removed', async () => {
    const queue = queues.getOrCreateQueue('transient-job')
    const added = await queue.add('n', {}, { delay: 600_000 })
    await queues.closeAll()

    const found = await queues.getJob('transient-job', added.id ?? '')

    await expect(found?.remove()).resolves.toBeUndefined()
  })
})
