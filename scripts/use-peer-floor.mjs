/**
 * @fileoverview Point the workspace overrides of the BullMQ stack at the lowest versions the peer
 * ranges admit, so the gates can run against them. The next install must be told not to hold the
 * lockfile: `pnpm install --no-frozen-lockfile`.
 * @layer scripts
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** The packages whose override this moves, each a peer dependency with a `^x.y.z` range. */
const STACK = ['bullmq', 'bullmq-otel', 'ioredis']

/**
 * Rewrite the overrides of the stack to the floor of each peer range.
 *
 * @param workspace - The text of `pnpm-workspace.yaml`.
 * @param peers - The `peerDependencies` of the package.
 * @returns The text with the three overrides at their floors.
 * @throws When a range is not `^x.y.z`, or an override line is not found exactly once.
 * @example
 * useFloor("  'ioredis': '6.1.0'\n…", { ioredis: '^6.0.0' })
 */
export function useFloor(workspace, peers) {
  return STACK.reduce((text, name) => {
    const floor = /^\^(\d+\.\d+\.\d+)$/.exec(peers[name] ?? '')?.[1]
    if (floor === undefined) throw new Error(`peer range of ${name} is not ^x.y.z`)
    const line = new RegExp(`^( +'${name}': )'[^']+'$`, 'gm')
    if (text.match(line)?.length !== 1) throw new Error(`no single override line for ${name}`)
    return text.replace(line, `$1'${floor}'`)
  }, workspace)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  const path = 'pnpm-workspace.yaml'
  writeFileSync(path, useFloor(readFileSync(path, 'utf8'), manifest.peerDependencies))
}
