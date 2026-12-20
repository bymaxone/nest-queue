#!/usr/bin/env node
/**
 * Dogfood smoke test — validates the published package shape before tagging.
 *
 * Validates:
 *   1. Build artifacts exist for every subpath (ESM bundle and .d.ts), and no CommonJS file does
 *   2. ESM import resolves the expected named exports (server + shared)
 *   3. `require()` of the same ESM bundles resolves the expected named exports
 *   4. Tarball contents (npm pack --dry-run) contain only dist/ + meta files
 *   5. The manifest still declares an explicit empty `dependencies`
 *   6. A minimal consumer (file: link in an OS temp dir), installed on the declared peer ranges
 *      with strict peer checking, resolves the root and `./shared` through the published `exports`
 *      map, with `import` *and* with `require()`
 *   7. Behavioral smoke against the built artifact: forRoot wires a DynamicModule
 *      and the fail-fast validation path still throws
 *
 * Exit codes: 0 pass · 1 assertion failed · 2 build artifacts missing.
 *
 * Usage: pnpm build && node scripts/dogfood-smoke-test.mjs
 *
 * With `PACKAGE_TARBALL=<file.tgz>` the checks run against that tarball instead of the working
 * tree: it is unpacked to a temporary directory, its `dist/` and manifest are the ones imported and
 * read, its listing is the one inspected, and the throwaway consumer installs the tarball itself,
 * not a link to the repository. A release passes the tarball it is about to publish, as a copy.
 */

import { execSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TARBALL = process.env.PACKAGE_TARBALL ? resolve(process.env.PACKAGE_TARBALL) : undefined
// Created lazily so an earlier `process.exit(2)` leaks no temp dir.
let consumerDir
let unpackDir

// The package under test: the working tree, or the unpacked tarball.
let ROOT = REPO_ROOT
if (TARBALL !== undefined) {
  if (!existsSync(TARBALL)) {
    console.error(`PACKAGE_TARBALL does not exist: ${TARBALL}`)
    process.exit(2)
  }
  unpackDir = mkdtempSync(join(tmpdir(), 'dogfood-package-'))
  const unpack = spawnSync('tar', ['-xzf', TARBALL, '-C', unpackDir], { encoding: 'utf8' })
  if (unpack.status !== 0) {
    console.error(`Could not unpack ${TARBALL}\n${unpack.stderr ?? ''}`)
    rmSync(unpackDir, { recursive: true, force: true })
    process.exit(2)
  }
  ROOT = join(unpackDir, 'package')
  // The peers (`@nestjs/*`, `bullmq`, `ioredis`, ...) resolve from the repository's own installed
  // modules, as they do when the checks run on the working tree.
  symlinkSync(join(REPO_ROOT, 'node_modules'), join(ROOT, 'node_modules'), 'dir')
}

const SUBPATHS = ['server', 'shared', 'observability', 'admin']
const ARTIFACT_EXTENSIONS = ['mjs', 'd.ts']
// The package is ESM-only: one of these in `dist/` means a CommonJS build came back.
const FORBIDDEN_EXTENSIONS = ['cjs', 'd.cts']

const EXPECTED_SERVER_EXPORTS = [
  'BymaxQueueModule',
  'BYMAX_QUEUE_OPTIONS',
  'BYMAX_QUEUE_REDIS_CLIENT',
  'BYMAX_QUEUE_CONNECTION_MODE',
  'BYMAX_QUEUE_RESOLVED_OPTIONS',
  'QueueService',
  'FlowService',
  'MetricsService',
  'ConnectionResolver',
  'WorkerRegistry',
  'QueueEventsRegistry',
  'Processor',
  'Process',
  'OnWorkerEvent',
  'OnQueueEvent',
  'QueueException',
  'QUEUE_ERROR_CODES',
  'QUEUE_ERROR_MESSAGES',
  'JOB_STATUS',
  'DEFAULT_WORKER_CONCURRENCY',
  'MAX_WORKER_CONCURRENCY',
  'DEFAULT_JOB_OPTIONS',
  'DEFAULT_METRICS_CACHE_TTL_MS',
  'DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS'
]

const EXPECTED_SHARED_EXPORTS = ['JOB_STATUS', 'QUEUE_ERROR_CODES']

const ALLOWED_TARBALL_PATHS = ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'dist/']

/**
 * Render everything a `spawnSync` result can tell us about a failure.
 *
 * `status` is `null` when the process never ran (ENOENT) or was killed (timeout),
 * and in both cases stdout and stderr are empty — so reporting only those brings
 * back a gate that fails without saying why. `error` and `signal` are where the
 * reason lives in exactly those cases.
 *
 * @param result - The `spawnSync` return value.
 * @returns A multi-line, human-readable description of the failure.
 */
const describeFailure = (result) =>
  [
    `status ${String(result.status)}`,
    result.signal ? `signal ${result.signal}` : null,
    result.error ? `spawn error: ${result.error.message}` : null,
    `--- stdout ---\n${result.stdout ?? ''}`,
    `--- stderr ---\n${result.stderr ?? ''}`
  ]
    .filter(Boolean)
    .join('\n')

let failures = 0
const fail = (msg) => {
  console.error(`  FAIL: ${msg}`)
  failures++
}
const pass = (msg) => console.log(`  PASS: ${msg}`)
const section = (title) => console.log(`\n-- ${title}`)

// -- 1. Build artifact presence ----------------------------------------------
section('1. Build artifacts')
for (const subpath of SUBPATHS) {
  for (const ext of ARTIFACT_EXTENSIONS) {
    const file = `dist/${subpath}/index.${ext}`
    if (!existsSync(resolve(ROOT, file))) {
      console.error(`Missing build artifact: ${file} — run \`pnpm build\` first.`)
      if (unpackDir) rmSync(unpackDir, { recursive: true, force: true })
      process.exit(2)
    }
    pass(file)
  }
  for (const ext of FORBIDDEN_EXTENSIONS) {
    const file = `dist/${subpath}/index.${ext}`
    if (existsSync(resolve(ROOT, file))) fail(`CommonJS artifact in an ESM-only build: ${file}`)
  }
}

// -- 2. ESM named exports ----------------------------------------------------
section('2. ESM named exports — server')
const serverEsm = await import(resolve(ROOT, 'dist/server/index.mjs'))
for (const name of EXPECTED_SERVER_EXPORTS) {
  if (name in serverEsm) {
    pass(`export ${name}`)
  } else {
    fail(`Missing export: ${name}`)
  }
}

section('3. ESM named exports — shared')
const sharedEsm = await import(resolve(ROOT, 'dist/shared/index.mjs'))
for (const name of EXPECTED_SHARED_EXPORTS) {
  if (name in sharedEsm) {
    pass(`export ${name}`)
  } else {
    fail(`Missing export: ${name}`)
  }
}

// -- 4. require() of the ESM bundles ------------------------------------------
section('4. require() exports')
const req = createRequire(import.meta.url)
const serverRequired = req(resolve(ROOT, 'dist/server/index.mjs'))
for (const name of EXPECTED_SERVER_EXPORTS) {
  if (name in serverRequired) {
    pass(`require server ${name}`)
  } else {
    fail(`Missing require() export: ${name}`)
  }
}
const sharedRequired = req(resolve(ROOT, 'dist/shared/index.mjs'))
for (const name of EXPECTED_SHARED_EXPORTS) {
  if (name in sharedRequired) {
    pass(`require shared ${name}`)
  } else {
    fail(`Missing require() export (shared): ${name}`)
  }
}

// -- 4b. Every subpath through the exports map --------------------------------
// The consumer in step 6 installs the required peers only, so it cannot load the observability
// entry. The package's own name resolves through the same `exports` map from inside its directory,
// where the optional peers are installed.
section('4b. Every subpath through the exports map, with import and require()')
for (const subpath of ['', '/shared', '/observability', '/admin']) {
  const specifier = `@bymax-one/nest-queue${subpath}`
  const probes = [
    ['module', `import 'reflect-metadata';await import('${specifier}');`],
    ['commonjs', `require('reflect-metadata');require('${specifier}');`]
  ]
  for (const [inputType, probe] of probes) {
    const result = spawnSync('node', [`--input-type=${inputType}`, '-e', probe], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 60_000
    })
    if (result.status === 0) pass(`${inputType}: ${specifier}`)
    else fail(`${inputType}: ${specifier}\n${describeFailure(result)}`)
  }
}

// -- 4c. The admin entry carries no exception class of its own ----------------
// A host recognises an error by `instanceof QueueException`. The admin bundle shares server helpers
// by source, and a second class bundled with them would throw errors that test false there.
section("4c. The admin entry throws the main entry's QueueException")
{
  const adminBundle = readFileSync(resolve(ROOT, 'dist/admin/index.mjs'), 'utf8')
  if (/\bextends\s+HttpException\b/.test(adminBundle)) {
    fail('dist/admin/index.mjs defines an exception class of its own')
  } else {
    pass('dist/admin/index.mjs defines no exception class')
  }
}

// -- 4d. The capability contributor needs no nest-core ------------------------
// The package describes itself to nest-core without importing it, so a consumer with no core installed
// still loads the root and admin entries. The observability entry imports nest-core on purpose and is
// out of scope here.
section('4d. The root and admin entries reference no nest-core, and the build wrote the version')
{
  for (const file of ['dist/server/index.mjs', 'dist/server/index.d.ts', 'dist/admin/index.mjs']) {
    const text = readFileSync(resolve(ROOT, file), 'utf8')
    if (text.includes('nest-core')) {
      fail(`${file} references nest-core`)
    } else {
      pass(`${file} references no nest-core`)
    }
  }
  const root = readFileSync(resolve(ROOT, 'dist/server/index.mjs'), 'utf8')
  const { version } = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'))
  if (root.includes('__BYMAX_QUEUE_VERSION__') || !root.includes(JSON.stringify(version))) {
    fail('dist/server/index.mjs does not carry the manifest version')
  } else {
    pass(`dist/server/index.mjs carries the manifest version ${version}`)
  }
}

// A refusal thrown from a helper the admin bundle shares with the server must be an instance of the
// class the main entry exports. The probe pollutes `Object.prototype` after wiring, which the guard
// refuses before any read is trusted, then tests the thrown error against the main entry's class.
{
  const probe = `
    const main = await import(${JSON.stringify(resolve(ROOT, 'dist/server/index.mjs'))})
    const admin = await import(${JSON.stringify(resolve(ROOT, 'dist/admin/index.mjs'))})
    const reads = new Proxy({}, { get: () => async () => 0 })
    const options = {
      queues: Object.freeze([Object.freeze({ name: 'probe', label: 'Probe' })]),
      maxFieldLength: 100, maxStackFrames: 5, maxStackTraces: 1, maxPayloadKeys: 5,
      maxPageSize: 10, defaultPageSize: 5, maxOffset: 100, timeoutMs: 1000
    }
    const view = { enqueueTimeoutMs: 1000, prefix: 'probe' }
    const service = new admin.QueueInspectionService(options, reads, reads, reads, view)
    Object.prototype.polluted = 1
    let threw
    try { await service.getQueue('probe') } catch (error) { threw = error }
    delete Object.prototype.polluted
    if (!(threw instanceof main.QueueException)) {
      throw new Error('not an instance of the main entry QueueException: ' + String(threw))
    }
    console.log(threw.getResponse().error.code)
  `
  const result = spawnSync('node', ['--input-type=module', '-e', probe], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000
  })
  if (result.status === 0) {
    pass(`a refusal thrown through the admin bundle is the main entry's QueueException`)
  } else {
    fail(`admin refusal is not the main entry's QueueException\n${describeFailure(result)}`)
  }
}

// -- 5. Tarball contents -----------------------------------------------------
section(TARBALL === undefined ? '5. Tarball contents (npm pack --dry-run)' : '5. Tarball contents')
try {
  let contentLines
  if (TARBALL === undefined) {
    const packOut = execSync('npm pack --dry-run 2>&1', { cwd: ROOT, encoding: 'utf8' })
    const SIZE_RE = /\s+[\d.]+\s*(?:[Mm][Bb]|[Kk][Bb]?|[Bb])\s+\S+/
    const SIZE_STRIP_RE = /.*npm notice\s+[\d.]+\s*(?:[Mm][Bb]|[Kk][Bb]?|[Bb])\s+/
    contentLines = packOut
      .split('\n')
      .filter((l) => l.includes('npm notice') && SIZE_RE.test(l))
      .map((l) => l.replace(SIZE_STRIP_RE, '').trim())
      .filter((l) => Boolean(l) && !l.startsWith('npm notice') && !/^sha\d+:/i.test(l))
  } else {
    // The listing of the file itself: every entry sits under `package/`.
    // `tar` gets the path as an argument, never through a shell, so no character in it is interpreted.
    const list = spawnSync('tar', ['-tzf', TARBALL], { encoding: 'utf8' })
    if (list.status !== 0)
      throw new Error(`tar could not list the tarball\n${describeFailure(list)}`)
    const listing = list.stdout
    contentLines = listing
      .split('\n')
      .filter((l) => l.startsWith('package/') && !l.endsWith('/'))
      .map((l) => l.slice('package/'.length))
  }
  const unexpected = contentLines.filter(
    (f) =>
      !ALLOWED_TARBALL_PATHS.some(
        (entry) => f === entry || (entry.endsWith('/') && f.startsWith(entry))
      )
  )
  if (unexpected.length === 0) {
    pass(`Tarball contains only dist/ + meta files (${contentLines.length} entries)`)
  } else {
    for (const f of unexpected) fail(`Unexpected file in tarball: ${f}`)
  }
  // LICENSE is listed in `files`, but npm silently omits an entry that does not
  // exist on disk — the package would ship MIT-licensed with no license text.
  if (contentLines.includes('LICENSE')) {
    pass('LICENSE is present in the tarball')
  } else {
    fail('LICENSE is missing from the tarball')
  }
} catch (err) {
  fail(`npm pack --dry-run failed: ${err instanceof Error ? err.message : String(err)}`)
}

// -- 5b. Zero-runtime-dependency contract ------------------------------------
// The empty `dependencies` object is the contract, not decoration: it is what the
// README, CLAUDE.md and the Dependabot config all assert about this package. It is
// also fragile — `pnpm add` rewrites the manifest and drops an empty object without
// a word, so the key disappears on an ordinary dependency bump and nothing else in
// the pipeline notices. Assert the key EXISTS and is empty; a missing key and an
// empty one are different claims, and only one of them is the contract.
section('5b. Zero-runtime-dependency contract')
const manifest = req(resolve(ROOT, 'package.json'))
const declared = Object.hasOwn(manifest, 'dependencies') ? manifest.dependencies : undefined
if (declared === undefined) {
  fail('package.json has no `dependencies` key — the zero-dependency contract is unstated')
} else if (declared === null || typeof declared !== 'object' || Array.isArray(declared)) {
  // A guard that throws is worse than no guard: the run dies on an opaque
  // TypeError instead of reporting which contract broke.
  fail(`package.json \`dependencies\` is not an object (got ${JSON.stringify(declared)})`)
} else if (Object.keys(declared).length > 0) {
  fail(`package.json declares runtime dependencies: ${Object.keys(declared).join(', ')}`)
} else {
  pass('package.json declares an explicit empty `dependencies`')
}

// -- 6. Consumer file: link smoke --------------------------------------------
section('6. Consumer file: link smoke (resolution check, import + require)')
try {
  consumerDir = mkdtempSync(join(tmpdir(), 'dogfood-consumer-'))
  // The ranges come from the manifest under test, so this consumer cannot drift from them.
  const requiredPeers = Object.fromEntries(
    Object.entries(manifest.peerDependencies).filter(
      ([name]) => !manifest.peerDependenciesMeta?.[name]?.optional
    )
  )
  writeFileSync(
    resolve(consumerDir, 'package.json'),
    JSON.stringify(
      {
        name: 'dogfood-consumer',
        version: '0.0.1',
        type: 'module',
        // Every required peer is declared explicitly rather than left to pnpm's
        // auto-install-peers: the point of this check is that a consumer who
        // followed the README's install line can resolve the package.
        // `rxjs` is a peer of the NestJS packages, not of this one.
        dependencies: {
          '@bymax-one/nest-queue': `file:${TARBALL ?? REPO_ROOT}`,
          ...requiredPeers,
          rxjs: '^7.8.0'
        }
      },
      null,
      2
    )
  )
  // `--strict-peer-dependencies` turns an unmet peer into a failed install; by default pnpm
  // installs anyway, and a consumer outside the declared ranges would still pass here.
  // `--ignore-scripts` is not a shortcut: this check proves the package RESOLVES,
  // and no lifecycle script participates in that. Leaving them on makes the check
  // fail for reasons that have nothing to do with this package — under pnpm 11 an
  // ignored build script is an ERROR (`ERR_PNPM_IGNORED_BUILDS`), and `bullmq`
  // pulls in `msgpackr-extract`, which builds natively. The repository itself is
  // unaffected because `pnpm-workspace.yaml` approves that build explicitly; a
  // throwaway consumer directory has no such policy and never will.
  const installResult = spawnSync(
    'pnpm',
    ['install', '--no-frozen-lockfile', '--ignore-scripts', '--strict-peer-dependencies'],
    { cwd: consumerDir, encoding: 'utf8', timeout: 180_000 }
  )
  if (installResult.status !== 0) {
    // pnpm reports this class of failure on stdout, not stderr. Printing only
    // stderr produced an empty reason and a gate that failed without saying why.
    fail(`pnpm install in consumer failed\n${describeFailure(installResult)}`)
  } else {
    pass('pnpm install with file: link succeeded')

    const esmProbe = [
      "import 'reflect-metadata';",
      "const m = await import('@bymax-one/nest-queue');",
      "if (!('BymaxQueueModule' in m)) process.exit(3);",
      "const s = await import('@bymax-one/nest-queue/shared');",
      "if (!('JOB_STATUS' in s)) process.exit(4);"
    ].join('')
    const esmResult = spawnSync('node', ['--input-type=module', '-e', esmProbe], {
      cwd: consumerDir,
      encoding: 'utf8',
      timeout: 60_000
    })
    if (esmResult.status === 0) {
      pass('ESM: both subpaths resolve via the exports map from consumer cwd')
    } else {
      fail(`ESM consumer import failed (code ${esmResult.status}): ${esmResult.stderr}`)
    }

    // A CommonJS consumer loads the same ESM bundle through `require(esm)`. An `exports` entry
    // with an `import` condition and no `default` one would make this throw
    // `ERR_PACKAGE_PATH_NOT_EXPORTED`.
    const cjsProbe = [
      "require('reflect-metadata');",
      "const m = require('@bymax-one/nest-queue');",
      "if (!('BymaxQueueModule' in m)) process.exit(3);",
      "const s = require('@bymax-one/nest-queue/shared');",
      "if (!('JOB_STATUS' in s)) process.exit(4);"
    ].join('')
    const cjsResult = spawnSync('node', ['--input-type=commonjs', '-e', cjsProbe], {
      cwd: consumerDir,
      encoding: 'utf8',
      timeout: 60_000
    })
    if (cjsResult.status === 0) {
      pass('require(): both subpaths resolve via the exports map from a CommonJS consumer')
    } else {
      fail(`CommonJS consumer require() failed (code ${cjsResult.status}): ${cjsResult.stderr}`)
    }
  }
} catch (err) {
  fail(`Consumer scaffolding failed: ${err instanceof Error ? err.message : String(err)}`)
} finally {
  if (consumerDir) {
    try {
      rmSync(consumerDir, { recursive: true, force: true })
    } catch {
      // ignore cleanup failures
    }
  }
}

// -- 7. Behavioral smoke — forRoot pipeline ----------------------------------
// Exercises the published artifact, not the source: a minimal `forRoot(...)` runs
// the full validate -> resolve -> conditional-registration pipeline and must
// return a DynamicModule descriptor. No Redis is contacted — the connection is
// opened by an async provider at module init, not by `forRoot`.
section('7. Behavioral smoke (forRoot + fail-fast validation)')
try {
  const { BymaxQueueModule, QueueException, QUEUE_ERROR_CODES } = serverEsm
  const dynamicModule = BymaxQueueModule.forRoot({
    connection: { url: 'redis://localhost:6379' }
  })
  const wired =
    dynamicModule.module === BymaxQueueModule &&
    Array.isArray(dynamicModule.providers) &&
    dynamicModule.providers.length > 0 &&
    Array.isArray(dynamicModule.exports)
  if (wired) {
    pass('forRoot({ connection }) returns a wired DynamicModule')
  } else {
    fail('forRoot did not return a wired DynamicModule descriptor')
  }

  // The fail-fast guard must survive bundling and tree-shaking: a build that
  // dropped it would accept a connectionless config and fail much later, at the
  // first enqueue, with an unrelated error.
  let threw = null
  try {
    BymaxQueueModule.forRoot({})
  } catch (err) {
    threw = err
  }
  // The stable code lives in the response envelope (`{ error: { code, ... } }`),
  // which is the shape consumers branch on — assert it, not the message.
  const thrownCode = threw instanceof QueueException ? threw.getResponse()?.error?.code : undefined
  if (thrownCode === QUEUE_ERROR_CODES.INVALID_OPTIONS) {
    pass('forRoot({}) throws QueueException(INVALID_OPTIONS)')
  } else {
    fail(`Expected QueueException(INVALID_OPTIONS) from forRoot({}), got: ${String(threw)}`)
  }
} catch (err) {
  fail(`Behavioral smoke threw: ${err instanceof Error ? err.message : String(err)}`)
}

if (unpackDir) {
  try {
    rmSync(unpackDir, { recursive: true, force: true })
  } catch {
    // ignore cleanup failures
  }
}

console.log('')
if (failures === 0) {
  console.log('All dogfood smoke assertions passed.')
  process.exit(0)
} else {
  console.error(`${failures} assertion(s) failed.`)
  process.exit(1)
}
