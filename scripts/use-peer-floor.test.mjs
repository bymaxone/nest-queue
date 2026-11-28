/**
 * @fileoverview The floor rewrite moves the three overrides and nothing else, and refuses what it
 * cannot read, so a CI leg never runs the newest versions while claiming the floor.
 * @layer scripts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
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
