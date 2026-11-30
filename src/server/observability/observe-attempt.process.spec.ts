/**
 * @fileoverview Runs an attempt through an observer that starts the processor and does not await it,
 * in a process of its own while `Promise[Symbol.species]` throws, and counts the unhandled rejections
 * that process reports. Inside
 * Jest `process.on('unhandledRejection')` never fires, so a unit spec cannot tell a heard rejection
 * from one that ends a Node process; this one can.
 * @layer test
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Job } from 'bullmq'
import { observeAttempt } from './observe-attempt'
import { QueueObserverRegistry } from './queue-observer'

const ROOT = join(__dirname, '..', '..', '..')

/**
 * The mutant Stryker has switched on in this Jest process, as the environment variable the
 * instrumented code of a child process reads it from.
 */
function strykerMutant(): Record<string, string> {
  const active = (globalThis as { __stryker__?: { activeMutant?: string } }).__stryker__
    ?.activeMutant
  return active === undefined ? {} : { __STRYKER_ACTIVE_MUTANT__: active }
}

/** The modules the child needs, bundled together so they share one copy of the waits. */
const ENTRY = `
export { observeAttempt } from ${JSON.stringify(join(__dirname, 'observe-attempt'))}
export { QueueObserverRegistry } from ${JSON.stringify(join(__dirname, 'queue-observer'))}
export { own } from ${JSON.stringify(join(__dirname, '..', 'utils', 'bounded-wait'))}
`

/**
 * What the child does: an attempt whose processor rejects after 40 ms, run through a hook that starts
 * it, drops the promise it was handed and answers at once, while reading `Promise[Symbol.species]`
 * throws. Nothing but the registry listens to the dropped promise. The attempt is read with a native
 * await of an owned promise, and the unhandled rejections are counted once the work has failed.
 */
const SCRIPT = `
const { observeAttempt, QueueObserverRegistry, own } = require(process.argv[2])
let unhandled = 0
process.on('unhandledRejection', () => { unhandled += 1 })
const failure = new Error('processor failed')
const registry = new QueueObserverRegistry()
registry.register({
  traceProcess: (_info, _carrier, run) => { void run(); return Promise.resolve('early') },
})
const job = { name: 'send', attemptsMade: 0, opts: { attempts: 1 } }
const processor = () => new Promise((_, reject) => setTimeout(() => reject(failure), 40))
const species = Object.getOwnPropertyDescriptor(Promise, Symbol.species)
async function main() {
  Object.defineProperty(Promise, Symbol.species, {
    configurable: true,
    get() { throw new Error('species read') },
  })
  let outcome
  try {
    await own(observeAttempt(registry, 'q', job, processor))
    outcome = 'resolved'
  } catch (error) {
    outcome = error === failure ? 'own error' : 'other error'
  }
  Object.defineProperty(Promise, Symbol.species, species)
  await new Promise((resolve) => setTimeout(resolve, 30))
  process.stdout.write(JSON.stringify({ outcome, unhandled }))
}
main()
`

describe('an attempt whose observer drops the operation while Promise[Symbol.species] throws, in a process of its own', () => {
  let directory: string

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'observe-attempt-'))
  })

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('reports the failure of the processor and leaves no rejection unhandled', async () => {
    // The same attempt in this process, which is what tells a mutation run that this spec exercises
    // it and has to run for its mutants.
    const registry = new QueueObserverRegistry()
    registry.register({ traceProcess: (_info, _carrier, run) => run() })
    const job = { name: 'send', attemptsMade: 0, opts: { attempts: 1 } } as unknown as Job
    const failure = new Error('here')
    await expect(observeAttempt(registry, 'q', job, () => Promise.reject(failure))).rejects.toBe(
      failure
    )

    const entry = join(directory, 'entry.ts')
    writeFileSync(entry, ENTRY)
    const built = spawnSync(
      join(ROOT, 'node_modules', '.bin', 'tsup'),
      [entry, '--no-config', '--format', 'cjs', '--out-dir', directory, '--silent'],
      { cwd: ROOT, encoding: 'utf8' }
    )
    expect(built.status).toBe(0)
    const script = join(directory, 'run.cjs')
    writeFileSync(script, SCRIPT)

    const run = spawnSync(process.execPath, [script, join(directory, 'entry.cjs')], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, ...strykerMutant(), NODE_PATH: join(ROOT, 'node_modules') }
    })

    expect(run.status).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual({ outcome: 'own error', unhandled: 0 })
  })
})
