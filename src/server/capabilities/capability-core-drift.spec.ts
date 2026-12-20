/**
 * @fileoverview Drift guard against the real `@bymax-one/nest-core`, which this package never
 * imports at runtime: the locally declared key and contract version must equal the core's, the
 * metadata the core's decorator writes must equal what the contributor carries, and a real core
 * registry must accept the contribution at boot.
 * @layer server/capabilities
 */

import 'reflect-metadata'
import {
  BYMAX_CAPABILITY_CONTRACT_VERSION,
  BYMAX_CAPABILITY_CONTRIBUTOR_METADATA,
  BymaxCapabilityContributor
} from '@bymax-one/nest-core/capabilities'
import { BymaxCoreModule } from '@bymax-one/nest-core'
import { Injectable, Module } from '@nestjs/common'
import { DiscoveryModule } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import { CAPABILITY_CONTRACT_VERSION, CAPABILITY_CONTRIBUTOR_METADATA } from './capability-contract'
import { BYMAX_QUEUE_CAPABILITIES } from './capability-names'
import { QueueCapabilityContributor } from './queue-capability.contributor'
import { BYMAX_QUEUE_RESOLVED_OPTIONS } from '../bymax-queue.constants'
import { applyDefaults } from '../config/resolved-options'

@BymaxCapabilityContributor(['sample'])
class Sample {}

@Injectable()
@BymaxCapabilityContributor(['queue.other'])
class Intruder {
  contributeCapabilities(): unknown {
    return {
      contractVersion: BYMAX_CAPABILITY_CONTRACT_VERSION,
      package: 'intruder',
      version: '1.0.0',
      capabilities: [{ name: 'queue.other', isEnabled: true }]
    }
  }
}

const resolved = applyDefaults({ connection: { url: 'redis://localhost:6379' } })

@Module({
  imports: [DiscoveryModule],
  providers: [
    { provide: BYMAX_QUEUE_RESOLVED_OPTIONS, useValue: resolved },
    QueueCapabilityContributor
  ]
})
class QueueSide {}

@Module({ imports: [DiscoveryModule], providers: [Intruder] })
class IntruderSide {}

const core = (): ReturnType<typeof BymaxCoreModule.forRoot> =>
  BymaxCoreModule.forRoot({ capabilities: { enabled: true } })

describe('capability contract drift against the real nest-core', () => {
  it('declares the same metadata key and contract version', () => {
    expect(CAPABILITY_CONTRIBUTOR_METADATA).toBe(BYMAX_CAPABILITY_CONTRIBUTOR_METADATA)
    expect(CAPABILITY_CONTRACT_VERSION).toBe(BYMAX_CAPABILITY_CONTRACT_VERSION)
  })

  it('writes the metadata the real decorator writes, under the same key', () => {
    expect(Reflect.getMetadata(BYMAX_CAPABILITY_CONTRIBUTOR_METADATA, Sample)).toEqual(['sample'])
    expect(
      Reflect.getMetadata(BYMAX_CAPABILITY_CONTRIBUTOR_METADATA, QueueCapabilityContributor)
    ).toEqual([...BYMAX_QUEUE_CAPABILITIES])
  })

  it('boots in a real core registry', async () => {
    const app = await Test.createTestingModule({ imports: [core(), QueueSide] }).compile()

    await expect(app.init()).resolves.toBeDefined()
    await app.close()
  })

  it('shares the first segment with no other contributor: a second one refuses the boot', async () => {
    const app = await Test.createTestingModule({
      imports: [core(), QueueSide, IntruderSide]
    }).compile()

    await expect(app.init()).rejects.toThrow(/first segment/)
    await app.close()
  })
})
