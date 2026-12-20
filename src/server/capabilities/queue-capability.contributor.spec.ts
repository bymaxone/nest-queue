/**
 * @fileoverview Unit tests of the capability contributor: every name is always listed, each flag
 * follows the option or the module it names, a failed lookup reads as disabled, and the
 * contribution carries names and flags only.
 * @layer server/capabilities
 */

import 'reflect-metadata'
import { readFileSync } from 'node:fs'
import type { ModuleRef } from '@nestjs/core'
import { BYMAX_QUEUE_CAPABILITIES } from './capability-names'
import { ADMIN_MODULE_MARKER, OBSERVABILITY_MODULE_MARKER } from './capability-markers'
import { QueueCapabilityContributor } from './queue-capability.contributor'
import { applyDefaults } from '../config/resolved-options'
import type { BymaxQueueModuleOptions } from '../interfaces/queue-module-options.interface'

const SECRET_URL = 'redis://user:hunter2@secret-host:6379'

function make(
  options: Partial<BymaxQueueModuleOptions>,
  imported: readonly symbol[] = [],
  failing = false
): QueueCapabilityContributor {
  const resolved = applyDefaults({
    connection: { url: SECRET_URL },
    prefix: 'tenant-a',
    ...options
  })
  const moduleRef = {
    get: (token: symbol): boolean => {
      if (failing) throw new Error('lookup failed')
      if (imported.includes(token)) return true
      throw new Error('not found')
    }
    // A partial fake of the one member the contributor reads; ModuleRef has no smaller shape.
  } as unknown as ModuleRef
  return new QueueCapabilityContributor(resolved, moduleRef)
}

function flags(contributor: QueueCapabilityContributor): Record<string, boolean> {
  return Object.fromEntries(
    contributor.contributeCapabilities().capabilities.map((c) => [c.name, c.isEnabled])
  )
}

describe('QueueCapabilityContributor', () => {
  it('lists every name, in order, with a bare default configuration', () => {
    const { capabilities, contractVersion, package: name } = make({}).contributeCapabilities()

    expect(capabilities.map((c) => c.name)).toEqual([...BYMAX_QUEUE_CAPABILITIES])
    expect(contractVersion).toBe(1)
    expect(name).toBe('@bymax-one/nest-queue')
    expect(flags(make({}))).toEqual({
      queue: true,
      'queue.flows': false,
      'queue.metrics': false,
      'queue.telemetry': false,
      'queue.admin': false,
      'queue.observability': false
    })
  })

  it('follows the options and the imported modules', () => {
    // Only whether telemetry is defined is read, so a partial fake stands in for Telemetry.
    const telemetry = { startSpan: () => undefined } as never
    const on = make({ flows: { enabled: true }, metrics: { enabled: true }, telemetry }, [
      ADMIN_MODULE_MARKER,
      OBSERVABILITY_MODULE_MARKER
    ])

    expect(Object.values(flags(on)).every(Boolean)).toBe(true)
    expect(flags(make({}, [ADMIN_MODULE_MARKER]))['queue.admin']).toBe(true)
    expect(flags(make({}, [ADMIN_MODULE_MARKER]))['queue.observability']).toBe(false)
    expect(flags(make({}, [OBSERVABILITY_MODULE_MARKER]))['queue.observability']).toBe(true)
    expect(flags(make({}, [OBSERVABILITY_MODULE_MARKER]))['queue.admin']).toBe(false)
  })

  it('reads each option on its own, so one switched on never turns on its neighbour', () => {
    // Only whether telemetry is defined is read, so a partial fake stands in for Telemetry.
    const telemetry = { startSpan: () => undefined } as never

    expect(flags(make({ metrics: { enabled: true } }))).toMatchObject({
      'queue.flows': false,
      'queue.metrics': true,
      'queue.telemetry': false
    })
    expect(flags(make({ telemetry }))).toMatchObject({
      'queue.flows': false,
      'queue.metrics': false,
      'queue.telemetry': true
    })
  })

  it('never throws and reads a failed module lookup as disabled', () => {
    const contributor = make({ flows: { enabled: true } }, [], true)

    expect(() => contributor.contributeCapabilities()).not.toThrow()
    expect(flags(contributor)).toMatchObject({
      queue: true,
      'queue.flows': true,
      'queue.admin': false
    })
  })

  it('marks no entry public', () => {
    const entries = make({}).contributeCapabilities().capabilities

    expect(entries.every((entry) => !('isPublic' in entry))).toBe(true)
  })

  it('carries names and flags only: no option value, queue name, connection or path', () => {
    const text = JSON.stringify(
      make({ prefix: 'tenant-a', flows: { enabled: true } }).contributeCapabilities()
    )

    for (const leaked of ['tenant-a', 'hunter2', 'secret-host', 'redis://', '/Users', '/home']) {
      expect(text).not.toContain(leaked)
    }
    for (const entry of make({}).contributeCapabilities().capabilities) {
      expect(Object.keys(entry).sort()).toEqual(['isEnabled', 'name'])
    }
  })

  it('reports the version of package.json', () => {
    const pkg = JSON.parse(readFileSync('./package.json', 'utf8')) as { version: string }

    expect(make({}).contributeCapabilities().version).toBe(pkg.version)
  })
})
