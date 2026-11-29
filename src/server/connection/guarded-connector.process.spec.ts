/**
 * @fileoverview Runs the guarded connector in a process of its own and plants strings under event
 * names on `Object.prototype` there. The streams Node builds read that prototype, which in a Jest
 * worker every spec file shares, so a plant made inside Jest also reaches the sockets that other
 * files left open.
 * @layer test
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GuardedConnector } from './guarded-connector'

const ROOT = join(__dirname, '..', '..', '..')
const ENTRY = join(__dirname, 'guarded-connector.ts')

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
 * What the child does: opens a socket through the connector, plants a string under each event name
 * while the socket is still connecting, and reports once the socket was destroyed and closed. The
 * server's own end is a Node stream too, so its table of listeners is cut from the prototype.
 */
const SCRIPT = `
const net = require('node:net')
const { GuardedConnector } = require(process.argv[2])
const EVENTS = [
  'OCSPResponse', 'connectionAttempt', 'connectionAttemptFailed', 'connectionAttemptTimeout',
  'drain', 'end', 'finish', 'keylog', 'lookup', 'pause', 'ready', 'resume', 'secureConnect',
  'session', 'timeout',
]
const server = net.createServer((socket) => {
  Object.setPrototypeOf(socket._events, null)
  socket.on('error', () => undefined)
})
server.listen(0, '127.0.0.1', async () => {
  const stream = await new GuardedConnector({ host: 'localhost', port: server.address().port }).connect()
  stream.on('error', () => undefined)
  const closed = new Promise((resolve) => stream.once('close', () => resolve()))
  const opened = new Promise((resolve) => {
    stream.once('connect', () => resolve(true))
    stream.once('error', () => resolve(false))
  })
  for (const event of EVENTS) {
    Object.defineProperty(Object.prototype, event, { value: 'planted', configurable: true, writable: true })
  }
  const connected = await opened
  stream.destroy()
  await closed
  for (const event of EVENTS) Reflect.deleteProperty(Object.prototype, event)
  server.close()
  process.stdout.write(JSON.stringify({ connected, destroyed: stream.destroyed }))
  process.exit(0)
})
`

describe('GuardedConnector in a process of its own', () => {
  let directory: string

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'guarded-connector-'))
  })

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('survives strings planted under many event names after the guard ran', async () => {
    // The same connect in this process, with nothing planted, which is what tells a mutation run
    // that this spec exercises the connector and has to run for its mutants.
    const server = net.createServer((socket) => socket.destroy())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    const here = await new GuardedConnector({ host: '127.0.0.1', port }).connect()
    here.on('error', () => undefined)
    expect(Object.getPrototypeOf((here as unknown as { _events: object })._events)).toBeNull()
    here.destroy()
    server.close()

    const bundle = join(directory, 'guarded-connector.cjs')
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
      env: { ...process.env, ...strykerMutant(), NODE_PATH: join(ROOT, 'node_modules') },
      timeout: 10_000
    })

    expect(run.status).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual({ connected: true, destroyed: true })
  }, 30_000)
})
