/**
 * @fileoverview The specs a peer-floor run leaves out, and how a run is recognised as one.
 * @layer tooling
 */
import { readFileSync } from 'node:fs'

/**
 * Specs that test against the development dependency on `@bymax-one/nest-core`, whose capability
 * registry the oldest core the peer range admits does not have. The contributor imports nothing
 * from the core, so those hosts stay supported; these files only prove it against a newer one.
 * Each name is listed on purpose: a new spec is never left out by a pattern.
 */
export const PEER_FLOOR_EXCLUDED_SPECS: readonly string[] = [
  'capability-core-installed.spec.ts',
  'capability-core-drift.spec.ts',
  'capability-core-boot.spec.ts'
]

/** The parts of the manifest that tell a peer-floor run apart. */
export interface FloorManifest {
  readonly devDependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
}

/**
 * Whether a manifest belongs to a peer-floor run: the shared peer-floor job rewrites the
 * development dependency on the core to the exact floor of its peer range. An install that merely
 * has the wrong core under a newer declared version is not one, so the exclusion cannot hide it.
 *
 * @param manifest - The `package.json` of the install.
 * @returns `true` when the declared development dependency equals the peer range's floor.
 * @example
 * isPeerFloorManifest({ devDependencies: { '@bymax-one/nest-core': '1.8.0' }, peerDependencies: { '@bymax-one/nest-core': '^1.8.0' } })
 */
export function isPeerFloorManifest(manifest: FloorManifest): boolean {
  const name = '@bymax-one/nest-core'
  const floor = /^\^(\d+\.\d+\.\d+)$/.exec(manifest.peerDependencies?.[name] ?? '')?.[1]
  return floor !== undefined && manifest.devDependencies?.[name] === floor
}

/**
 * Whether this install is a peer-floor run.
 *
 * @returns The verdict of {@link isPeerFloorManifest} on the working directory's manifest.
 */
export function isPeerFloorRun(): boolean {
  return isPeerFloorManifest(JSON.parse(readFileSync('./package.json', 'utf8')) as FloorManifest)
}
