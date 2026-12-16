/**
 * @fileoverview Reads queues through the administration service against a real Redis: a failed job
 * is listed with its state and described without its payload, a paused queue shows in the overview,
 * a name that was not declared is refused without opening a queue, a cursor stays with its list, and
 * the oldest and newest orders and the three extra states come back in the order they promise.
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

const MARKER = 'PAYLOAD-MARKER-4471'
const QUEUES = ['inspect-failed', 'inspect-paused', 'inspect-order', 'inspect-states']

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

/** The error code carried by a refusal. */
async function codeOf(attempt: Promise<unknown>): Promise<string | undefined> {
  try {
    await attempt
  } catch (error) {
    return (error as { response?: { error?: { code?: string } } }).response?.error?.code
  }
  return undefined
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

describe('E2E — the administration reads', () => {
  it('lists a job that failed past its attempts and describes it without its payload', async () => {
    app.get(WorkerRegistry).register({
      queueName: 'inspect-failed',
      handler: () => Promise.reject(new Error('boom'))
    })
    await queues.enqueue('inspect-failed', 'send', { secret: MARKER }, { attempts: 1 })

    await waitFor(
      async () =>
        (await inspection.listJobs('inspect-failed', { state: 'failed' })).items.length === 1
    )
    const page = await inspection.listJobs('inspect-failed', { state: 'failed' })
    const found = await inspection.getJob('inspect-failed', page.items[0]?.id ?? '')

    expect(page.items[0]).toMatchObject({ state: 'failed', name: 'send', failedReason: 'boom' })
    expect(found.payload).toMatchObject({ keyNames: ['secret'], isKeyListTruncated: false })
    expect(JSON.stringify([page, found])).not.toContain(MARKER)
  })

  it('shows a paused queue in the overview', async () => {
    await queues.enqueue('inspect-paused', 'later', {})
    await queues.getCachedQueues().get('inspect-paused')?.pause()

    const overview = await inspection.getQueue('inspect-paused')

    expect(overview).toMatchObject({ status: 'ok', isPaused: true })
    // BullMQ 6 pauses with a flag: the jobs stay in `waiting`, and the `paused` list is only the
    // residue of data written by an older release.
    expect(overview.counts).toMatchObject({ waiting: 1, paused: 0 })
  })

  it('refuses an undeclared name without opening a queue', async () => {
    const before = queues.getCachedQueues().size

    const codes = [
      await codeOf(inspection.getQueue('never-declared')),
      await codeOf(inspection.listJobs('never-declared', { state: 'failed' })),
      await codeOf(inspection.getJob('never-declared', '1')),
      await codeOf(inspection.listSchedulers('never-declared'))
    ]

    expect(codes).toStrictEqual(Array(4).fill('queue.queue_not_found'))
    expect(queues.getCachedQueues().size).toBe(before)
  })

  it('keeps a cursor with the queue, state and order that issued it', async () => {
    for (let i = 0; i < 3; i += 1)
      await queues.enqueue('inspect-order', 'n', { i }, { delay: 600_000 })
    const issued = await inspection.listJobs('inspect-order', { state: 'delayed', limit: 1 })
    const cursor = issued.nextCursor ?? ''

    expect(await codeOf(inspection.listJobs('inspect-failed', { state: 'delayed', cursor }))).toBe(
      'queue.invalid_query'
    )
    expect(await codeOf(inspection.listJobs('inspect-order', { state: 'waiting', cursor }))).toBe(
      'queue.invalid_query'
    )
    expect(
      await codeOf(
        inspection.listJobs('inspect-order', { state: 'delayed', cursor, order: 'oldest' })
      )
    ).toBe('queue.invalid_query')
  })

  it('orders newest and oldest as promised, and pages through every job once', async () => {
    const all = await inspection.listJobs('inspect-order', { state: 'delayed', limit: 10 })
    const oldest = await inspection.listJobs('inspect-order', {
      state: 'delayed',
      limit: 10,
      order: 'oldest'
    })
    const ids = all.items.map((item) => Number(item.id))
    const first = await inspection.listJobs('inspect-order', { state: 'delayed', limit: 2 })
    const second = await inspection.listJobs('inspect-order', {
      state: 'delayed',
      limit: 2,
      cursor: first.nextCursor ?? ''
    })

    expect(ids).toHaveLength(3)
    expect(oldest.items.map((item) => Number(item.id))).toStrictEqual([...ids].reverse())
    expect([...first.items, ...second.items].map((item) => item.id)).toStrictEqual(
      all.items.map((item) => item.id)
    )
    expect(second.nextCursor).toBeNull()
  })

  it('reads prioritized and waiting-children jobs in their own ranges, and no paused residue', async () => {
    await queues.enqueue('inspect-states', 'p', {}, { priority: 5 })
    await queues.getCachedQueues().get('inspect-states')?.pause()
    await queues.enqueue('inspect-states', 'w', {})

    const prioritized = await inspection.listJobs('inspect-states', { state: 'prioritized' })
    const waiting = await inspection.listJobs('inspect-states', { state: 'waiting' })
    const paused = await inspection.listJobs('inspect-states', { state: 'paused' })
    const children = await inspection.listJobs('inspect-states', { state: 'waiting-children' })

    expect(prioritized.items.map((item) => item.name)).toStrictEqual(['p'])
    expect(waiting.items.map((item) => item.name)).toStrictEqual(['w'])
    expect(paused.items).toStrictEqual([])
    expect(children.items).toStrictEqual([])
  })
})
