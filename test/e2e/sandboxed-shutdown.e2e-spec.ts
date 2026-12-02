/**
 * @fileoverview What a host with a sandboxed worker sees after `app.close()` ends the drain budget
 * with the job still running, against a real Redis: the process exits by itself, and the job is not
 * recorded by the stopped worker, so the next consumer runs it again.
 * @layer test/e2e
 */

import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import { startRedisContainer, type RedisContainer } from './setup/testcontainers'

/** How long the harness lets the host live before it kills it. */
const HOST_CAP_MS = 30_000

/** The installed BullMQ version, read from the `package.json` above its resolved entry. */
function bullmqVersion(): readonly number[] {
  let dir = dirname(require.resolve('bullmq'))
  while (!dir.endsWith('bullmq') || !existsSync(resolve(dir, 'package.json'))) {
    if (dirname(dir) === dir) throw new Error('No package.json found above the bullmq entry')
    dir = dirname(dir)
  }
  const { version } = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')) as {
    version: string
  }
  return version.split('.').map(Number)
}

/** Whether the installed BullMQ is 6.6.1 or later, where a worker thread is left to end by itself. */
function threadOutlivesDrain(): boolean {
  const [major = 0, minor = 0, patch = 0] = bullmqVersion()
  return major * 1e6 + minor * 1e3 + patch >= 6_006_001
}

/**
 * The cap for a worker thread. From BullMQ 6.6.1 the thread may run about 30 s before BullMQ
 * terminates it; before that it is terminated when the drain budget ends, so the ordinary cap holds.
 */
const THREAD_HOST_CAP_MS = threadOutlivesDrain() ? 45_000 : HOST_CAP_MS

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

let redis: RedisContainer
let connection: Redis

beforeAll(async () => {
  const root = resolve(__dirname, '../..')
  if (!existsSync(resolve(root, 'dist/server/index.mjs')))
    execFileSync('pnpm', ['build'], { cwd: root })
  redis = await startRedisContainer()
  connection = new Redis(redis.url, { maxRetriesPerRequest: null })
}, 120_000)

afterAll(async () => {
  await connection.quit()
  await redis.stop()
})

/** Run the fixture host until it exits, or kill it after `capMs`. */
async function runHost(
  env: Record<string, string>,
  capMs = HOST_CAP_MS
): Promise<{
  killedByHarness: boolean
  closed: boolean
  stderr: string
}> {
  const child = spawn(process.execPath, [resolve(__dirname, 'fixtures/sandboxed-host.child.mjs')], {
    env: { ...process.env, REDIS_URL: redis.url, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
  const running = (): boolean => child.exitCode === null && child.signalCode === null
  const waitUntil = Date.now() + capMs
  while (running() && Date.now() < waitUntil) await sleep(100)
  const killedByHarness = running()
  if (killedByHarness) child.kill('SIGKILL')
  return { killedByHarness, closed: stdout.includes('CLOSED'), stderr }
}

/** The state of the host's only job, read once the host is gone. */
async function stateOfJob(queueName: string): Promise<string> {
  const queue = new Queue(queueName, { connection })
  try {
    return await queue.getJobState('only')
  } finally {
    await queue.close()
  }
}

describe('E2E — a sandboxed job that outlasts the drain budget', () => {
  it('lets the host exit when the job succeeds after the budget ended', async () => {
    const host = await runHost({ QUEUE_NAME: 'late-success', JOB_MS: '4000' })

    expect(host.closed).toBe(true)
    expect(host.killedByHarness).toBe(false)
    expect(host.stderr).not.toContain('CHILD ERROR')
    expect(await stateOfJob('late-success')).toBe('active')
  }, 90_000)

  it('lets the host exit when the job reports progress after the budget ended', async () => {
    const host = await runHost({ QUEUE_NAME: 'late-progress', JOB_MS: '4000', PROGRESS_MS: '300' })

    expect(host.closed).toBe(true)
    expect(host.killedByHarness).toBe(false)
    expect(host.stderr).not.toContain('CHILD ERROR')
    expect(await stateOfJob('late-progress')).toBe('active')
  }, 90_000)

  it('leaves a worker-thread job to be run again instead of recording it as failed', async () => {
    const host = await runHost(
      { QUEUE_NAME: 'late-thread', JOB_MS: '60000', USE_THREADS: 'true' },
      THREAD_HOST_CAP_MS
    )

    expect(host.closed).toBe(true)
    expect(await stateOfJob('late-thread')).toBe('active')
    expect(host.killedByHarness).toBe(false)

    // The next consumer finds the lock expired and runs the stalled job again.
    const successor = new Worker('late-thread', () => Promise.resolve('retried'), {
      connection,
      lockDuration: 2000,
      stalledInterval: 500
    })
    try {
      const waitUntil = Date.now() + 20_000
      while ((await stateOfJob('late-thread')) !== 'completed' && Date.now() < waitUntil)
        await sleep(200)
      expect(await stateOfJob('late-thread')).toBe('completed')
    } finally {
      await successor.close()
    }
  }, 90_000)

  it('records the result of a job that finishes within the budget', async () => {
    const host = await runHost({
      QUEUE_NAME: 'in-time',
      JOB_MS: '1500',
      DRAIN_TIMEOUT_MS: '15000'
    })

    expect(host.killedByHarness).toBe(false)
    expect(await stateOfJob('in-time')).toBe('completed')
  }, 90_000)
})

/** A path the job's code writes when it runs to its end, in a directory made for this run. */
function markerPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'nest-queue-marker-')), 'ran')
}

describe('E2E — what a sandboxed job still does after the drain budget ended', () => {
  it('runs the job to its end although its outcome is dropped', async () => {
    const marker = markerPath()

    const host = await runHost({
      QUEUE_NAME: 'limit-keeps-running',
      JOB_MS: '4000',
      MARKER: marker
    })

    expect(host.closed).toBe(true)
    expect(host.killedByHarness).toBe(false)
    expect(existsSync(marker)).toBe(true)
    expect(await stateOfJob('limit-keeps-running')).toBe('active')
  }, 90_000)

  it('runs the job once a processor that was still loading has loaded, and the host stays alive', async () => {
    const marker = markerPath()

    const host = await runHost(
      {
        QUEUE_NAME: 'limit-slow-load',
        PROCESSOR: 'sandboxed-slow-load',
        LOAD_MS: '4000',
        JOB_MS: '10',
        MARKER: marker
      },
      15_000
    )

    expect(host.closed).toBe(true)
    expect(host.killedByHarness).toBe(true)
    expect(existsSync(marker)).toBe(true)
    expect(await stateOfJob('limit-slow-load')).toBe('active')
  }, 90_000)
})
