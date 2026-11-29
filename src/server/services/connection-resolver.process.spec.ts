/**
 * @fileoverview Boots the connection resolver with sentinels in a process of its own, against a client
 * whose first connect rejects, and counts the unhandled rejections that process reports. Inside Jest
 * `process.on('unhandledRejection')` never fires, so a unit spec cannot tell a heard rejection from
 * one that ends a Node process; this one can.
 * @layer test
 */

import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Redis } from 'ioredis'
import { ConnectionResolver } from './connection-resolver.service'

const ROOT = join(__dirname, '..', '..', '..')
const ENTRY = join(__dirname, 'connection-resolver.service.ts')

const redisConstructor = jest.fn<Redis, unknown[]>()

jest.mock('ioredis', () => ({
  AbstractConnector: jest.requireActual<{ AbstractConnector: unknown }>('ioredis')
    .AbstractConnector,
  Redis: jest.fn().mockImplementation((...args: unknown[]): Redis => redisConstructor(...args))
}))

/**
 * The mutant Stryker has switched on in this Jest process, as the environment variable the
 * instrumented code of a child process reads it from.
 */
function strykerMutant(): Record<string, string> {
  const active = (globalThis as { __stryker__?: { activeMutant?: string } }).__stryker__
    ?.activeMutant
  return active === undefined ? {} : { __STRYKER_ACTIVE_MUTANT__: active }
}

/**
 * A ready client for the boot in this process. Its connect resolves: a rejection here would end this
 * Jest process under a mutant that drops the listener, where only the child can count it.
 */
class FakeRedis extends EventEmitter {
  status = 'ready'
  readonly options = { maxRetriesPerRequest: null }
  readonly connector = { connect: (): Promise<string> => Promise.resolve('stream') }
  readonly connect = (): Promise<undefined> => Promise.resolve(undefined)
  readonly duplicate = (): undefined => undefined
  readonly disconnect = (): undefined => undefined
  readonly quit = (): Promise<string> => Promise.resolve('OK')
}

/**
 * What the child does: a client whose connect rejects, as a sentinel client's does when no sentinel
 * answers, handed to the bundle in place of ioredis's `Redis`; a boot with sentinels; and the
 * unhandled rejections counted once the connect has failed.
 */
const SCRIPT = `
require('reflect-metadata')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
class FakeRedis extends EventEmitter {
  constructor() {
    super()
    this.status = 'ready'
    this.options = { maxRetriesPerRequest: null }
    this.connector = { connect: () => Promise.resolve('stream') }
  }
  connect() { return Promise.reject(new Error('sentinels unreachable')) }
  duplicate() { return undefined }
  disconnect() { return undefined }
  quit() { return Promise.resolve('OK') }
}
const load = Module._load
const ioredis = require('ioredis')
Module._load = function (request, ...rest) {
  if (request === 'ioredis') return { AbstractConnector: ioredis.AbstractConnector, Redis: FakeRedis }
  return Reflect.apply(load, this, [request, ...rest])
}
const { Logger } = require('@nestjs/common')
Logger.overrideLogger(false)
const { ConnectionResolver } = require(process.argv[2])
let unhandled = 0
process.on('unhandledRejection', () => { unhandled += 1 })
async function main() {
  const resolver = new ConnectionResolver({
    connection: { options: { sentinels: [{ host: '127.0.0.1', port: 26379 }], name: 'mymaster' } },
  })
  await resolver.init()
  await new Promise((resolve) => setTimeout(resolve, 20))
  process.stdout.write(JSON.stringify({ mode: resolver.getMode(), unhandled }))
}
main()
`

describe('a sentinel boot whose first connect rejects, in a process of its own', () => {
  let directory: string

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'connection-resolver-'))
  })

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('does not fail the boot and leaves no rejection unhandled', async () => {
    // The same boot in this process, which is what tells a mutation run that this spec exercises
    // it and has to run for its mutants.
    redisConstructor.mockReturnValue(new FakeRedis() as unknown as Redis)
    const here = new ConnectionResolver({
      connection: { options: { sentinels: [{ host: '127.0.0.1', port: 26379 }], name: 'mymaster' } }
    })
    await here.init()
    expect(here.getMode()).toBe('mode-b-owned')

    const bundle = join(directory, 'connection-resolver.service.cjs')
    const built = spawnSync(
      join(ROOT, 'node_modules', '.bin', 'tsup'),
      [ENTRY, '--no-config', '--format', 'cjs', '--out-dir', directory, '--silent'],
      { cwd: ROOT, encoding: 'utf8' }
    )
    expect(built.status).toBe(0)
    const script = join(directory, 'run.cjs')
    writeFileSync(script, SCRIPT)

    const run = spawnSync(process.execPath, [script, bundle], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, ...strykerMutant(), NODE_PATH: join(ROOT, 'node_modules') }
    })

    expect(run.status).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual({ mode: 'mode-b-owned', unhandled: 0 })
  })
})
