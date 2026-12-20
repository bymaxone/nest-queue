/**
 * @fileoverview The contribution against a real core registry: it boots, and a second contributor
 * claiming the first segment `queue` refuses the boot. Needs a core that reads capabilities, so the
 * peer-floor run excludes this file by name.
 * @layer server/capabilities
 */

import 'reflect-metadata'
import {
  BYMAX_CAPABILITY_CONTRACT_VERSION,
  BymaxCapabilityContributor
} from '@bymax-one/nest-core/capabilities'
import { BymaxCoreModule } from '@bymax-one/nest-core'
import { Injectable, Module } from '@nestjs/common'
import { DiscoveryModule } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import { QueueCapabilityContributor } from './queue-capability.contributor'
import { BYMAX_QUEUE_RESOLVED_OPTIONS } from '../bymax-queue.constants'
import { applyDefaults } from '../config/resolved-options'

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

describe('capability contribution in a real core registry', () => {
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
