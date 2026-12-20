/**
 * @fileoverview Both sides of each marker: the string the contributor looks up equals the one the
 * optional module provides, and importing the module makes the contributor report it.
 * @layer server/capabilities
 */

import 'reflect-metadata'
import type { ModuleMetadata } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { BymaxQueueModule, ConnectionResolver } from '@bymax-one/nest-queue'
import { BymaxQueueAdminModule } from '../../admin/bymax-queue-admin.module'
import { BymaxQueueObservabilityModule } from '../../observability/observability.module'
import { ADMIN_MODULE_MARKER, OBSERVABILITY_MODULE_MARKER } from './capability-markers'
import { QueueCapabilityContributor } from './queue-capability.contributor'

async function flagsWith(
  imports: NonNullable<ModuleMetadata['imports']>
): Promise<Record<string, boolean>> {
  const app = await Test.createTestingModule({
    imports: [
      BymaxQueueModule.forRoot({ connection: { url: 'redis://localhost:6379' } }),
      ...imports
    ]
  })
    .overrideProvider(ConnectionResolver)
    .useValue({
      getClient: jest.fn(),
      getMode: jest.fn(),
      teardown: jest.fn().mockResolvedValue(undefined)
    })
    .compile()
  const { capabilities } = app.get(QueueCapabilityContributor).contributeCapabilities()
  await app.close()
  return Object.fromEntries(capabilities.map((c) => [c.name, c.isEnabled]))
}

describe('capability markers', () => {
  it('are the agreed global symbols', () => {
    expect(ADMIN_MODULE_MARKER).toBe(Symbol.for('bymax-one:queue:admin'))
    expect(OBSERVABILITY_MODULE_MARKER).toBe(Symbol.for('bymax-one:queue:observability'))
    expect(ADMIN_MODULE_MARKER.description).toBe('bymax-one:queue:admin')
    expect(OBSERVABILITY_MODULE_MARKER.description).toBe('bymax-one:queue:observability')
  })

  it('report neither module when neither is imported', async () => {
    expect(await flagsWith([])).toMatchObject({
      'queue.admin': false,
      'queue.observability': false
    })
  })

  it('report each module when it is imported', async () => {
    const admin = BymaxQueueAdminModule.forRoot({ queues: [{ name: 'email', label: 'E-mail' }] })

    expect(await flagsWith([admin])).toMatchObject({
      'queue.admin': true,
      'queue.observability': false
    })
    expect(await flagsWith([BymaxQueueObservabilityModule])).toMatchObject({
      'queue.admin': false,
      'queue.observability': true
    })
  })
})
