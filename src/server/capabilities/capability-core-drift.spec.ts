/**
 * @fileoverview Drift guard against the real `@bymax-one/nest-core`, which this package never
 * imports at runtime: the locally declared key and contract version must equal the core's, and the
 * metadata the core's decorator writes must equal what the contributor carries.
 * @layer server/capabilities
 */

import 'reflect-metadata'
import {
  BYMAX_CAPABILITY_CONTRACT_VERSION,
  BYMAX_CAPABILITY_CONTRIBUTOR_METADATA,
  BymaxCapabilityContributor
} from '@bymax-one/nest-core/capabilities'
import { CAPABILITY_CONTRACT_VERSION, CAPABILITY_CONTRIBUTOR_METADATA } from './capability-contract'
import { BYMAX_QUEUE_CAPABILITIES } from './capability-names'
import { QueueCapabilityContributor } from './queue-capability.contributor'

@BymaxCapabilityContributor(['sample'])
class Sample {}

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
})
