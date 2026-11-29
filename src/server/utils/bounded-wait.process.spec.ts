/**
 * @fileoverview Runs the bounded waits on hostile hosts in a process of its own and counts the
 * unhandled rejections that process reports. Inside Jest `process.on('unhandledRejection')` never
 * fires, so a unit spec cannot tell a heard rejection from one that ends a Node process; this one can.
 * @layer test
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { joinAll, startWait } from './bounded-wait'

const ROOT = join(__dirname, '..', '..', '..')
const ENTRY = join(__dirname, 'bounded-wait.ts')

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
 * What the child does: three waits whose work rejects where the wait cannot read it the usual way,
 * each followed by a turn of the event loop, with the unhandled rejections counted per wait.
 */
const SCRIPT = `
const { startWait, joinAll } = require(process.argv[2])
let unhandled = 0
process.on('unhandledRejection', () => { unhandled += 1 })
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
async function refusedBeforeAwait() {
  Object.defineProperty(Object.prototype, 'then', { configurable: true, value: () => undefined })
  let outcome
  try {
    const wait = startWait(Promise.reject(new Error('late failure')), 1000)
    outcome = await wait.result
    wait.release()
  } finally {
    Reflect.deleteProperty(Object.prototype, 'then')
  }
  return { state: outcome.state, own: outcome.v.message === 'late failure' }
}
async function hostileConstructor() {
  const original = Object.getOwnPropertyDescriptor(Promise.prototype, 'constructor')
  const work = Promise.reject(new Error('lib-own-rejection'))
  Object.defineProperty(Promise.prototype, 'constructor', {
    configurable: true,
    get() { throw new Error('hostile read') },
  })
  let wait
  try {
    wait = startWait(work, 1000)
  } finally {
    Object.defineProperty(Promise.prototype, 'constructor', original)
  }
  const outcome = await wait.result
  wait.release()
  return { state: outcome.state }
}
async function laterRejection() {
  const first = new Error('first')
  const caught = await joinAll([Promise.reject(first), Promise.reject(new Error('second'))]).then(
    () => 'resolved',
    (error) => (error === first ? 'first' : 'other')
  )
  return { caught }
}
async function main() {
  const out = {}
  for (const [name, run] of Object.entries({ refusedBeforeAwait, hostileConstructor, laterRejection })) {
    const before = unhandled
    out[name] = await run()
    await settle()
    out[name].unhandled = unhandled - before
  }
  process.stdout.write(JSON.stringify(out))
}
main()
`

describe('the bounded waits on a hostile host, in a process of its own', () => {
  let directory: string

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'bounded-wait-'))
  })

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('leaves no rejection unheard when a wait is refused, the constructor throws, or a later work fails', async () => {
    // The same waits in this process, which is what tells a mutation run that this spec exercises
    // them and has to run for their mutants.
    const wait = startWait(Promise.resolve('x'), 1000)
    expect((await wait.result).state).toBe('done')
    wait.release()
    await expect(joinAll([Promise.resolve(1)])).resolves.toBeUndefined()

    const bundle = join(directory, 'bounded-wait.cjs')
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
    expect(JSON.parse(run.stdout)).toEqual({
      refusedBeforeAwait: { state: 'failed', own: false, unhandled: 0 },
      hostileConstructor: { state: 'failed', unhandled: 0 },
      laterRejection: { caught: 'first', unhandled: 0 }
    })
  })
})
