/**
 * @fileoverview The contributor is harmless wherever it sits: with the core's foundation module
 * installed but no capability registry reading it, the application boots and the contributor still
 * answers. This spec uses only what every supported core exposes, so it runs at the peer floor too.
 * @layer server/capabilities
 */

import 'reflect-metadata'
import { Test } from '@nestjs/testing'
import { BymaxCoreModule } from '@bymax-one/nest-core'
import { BymaxQueueModule, ConnectionResolver } from '@bymax-one/nest-queue'
import { QueueCapabilityContributor } from './queue-capability.contributor'

describe('capability contributor beside a core that does not read it', () => {
  it('boots with the core installed and still answers', async () => {
    const app = await Test.createTestingModule({
      imports: [
        BymaxCoreModule.forRoot(),
        BymaxQueueModule.forRoot({ connection: { url: 'redis://localhost:6379' } })
      ]
    })
      .overrideProvider(ConnectionResolver)
      .useValue({
        getClient: jest.fn(),
        getMode: jest.fn(),
        teardown: jest.fn().mockResolvedValue(undefined)
      })
      .compile()

    await expect(app.init()).resolves.toBeDefined()
    expect(app.get(QueueCapabilityContributor).contributeCapabilities().package).toBe(
      '@bymax-one/nest-queue'
    )
    await app.close()
  })
})
