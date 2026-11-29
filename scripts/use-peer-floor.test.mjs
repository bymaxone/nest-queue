/**
 * @fileoverview The floor rewrite moves the three overrides and nothing else, and refuses what it
 * cannot read, so a CI leg never runs the newest versions while claiming the floor.
 * @layer scripts
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { useFloor } from './use-peer-floor.mjs'

const peers = { bullmq: '^6.0.0', 'bullmq-otel': '^2.0.0', ioredis: '^6.0.0' }
const workspace =
  "overrides:\n  'bullmq': '6.7.10'\n  'bullmq-otel': '2.0.1'\n  'ioredis': '6.1.0'\n  'other': '1.2.3'\n"

test('moves each override of the stack to the floor of its peer range', () => {
  assert.equal(
    useFloor(workspace, peers),
    "overrides:\n  'bullmq': '6.0.0'\n  'bullmq-otel': '2.0.0'\n  'ioredis': '6.0.0'\n  'other': '1.2.3'\n"
  )
})

test('reads the workspace and the manifest of this repository', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  const moved = useFloor(readFileSync('pnpm-workspace.yaml', 'utf8'), manifest.peerDependencies)
  assert.match(moved, /^ +'ioredis': '6\.0\.0'$/m)
})

test('refuses a range that is not a caret range', () => {
  assert.throws(() => useFloor(workspace, { ...peers, ioredis: '>=6' }), /not \^x\.y\.z/)
})

test('refuses a workspace with no override line for a package', () => {
  assert.throws(() => useFloor(workspace.replace("  'ioredis': '6.1.0'\n", ''), peers), /ioredis/)
})

test('rewrites the workspace file of the directory it is run in', () => {
  const directory = mkdtempSync(join(tmpdir(), 'peer-floor-'))
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ peerDependencies: peers }))
    writeFileSync(join(directory, 'pnpm-workspace.yaml'), workspace)
    const script = fileURLToPath(new URL('use-peer-floor.mjs', import.meta.url))
    execFileSync(process.execPath, [script], { cwd: directory })
    const written = readFileSync(join(directory, 'pnpm-workspace.yaml'), 'utf8')
    assert.match(written, /^ +'ioredis': '6\.0\.0'$/m)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('rewrites the workspace when it is run through a symlinked path', () => {
  const directory = mkdtempSync(join(tmpdir(), 'peer-floor-link-'))
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ peerDependencies: peers }))
    writeFileSync(join(directory, 'pnpm-workspace.yaml'), workspace)
    const link = join(directory, 'linked-floor.mjs')
    symlinkSync(fileURLToPath(new URL('use-peer-floor.mjs', import.meta.url)), link)
    execFileSync(process.execPath, [link], { cwd: directory })
    const written = readFileSync(join(directory, 'pnpm-workspace.yaml'), 'utf8')
    assert.match(written, /^ +'ioredis': '6\.0\.0'$/m)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
