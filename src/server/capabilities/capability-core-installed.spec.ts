/**
 * @fileoverview Fails, never skips, when the installed core lacks the capability subpath, so a
 * broken development install cannot silently switch off the drift checks that compare this package
 * with the real core. The peer-floor run excludes this file by name, because there the core is the
 * oldest one the peer range admits.
 * @layer server/capabilities
 */

describe('the installed nest-core', () => {
  it('exports the capability subpath the drift checks read', async () => {
    const subpath = await import('@bymax-one/nest-core/capabilities')

    expect(typeof subpath.BYMAX_CAPABILITY_CONTRACT_VERSION).toBe('number')
    expect(typeof subpath.BYMAX_CAPABILITY_CONTRIBUTOR_METADATA).toBe('string')
    expect(typeof subpath.BymaxCapabilityContributor).toBe('function')
  })
})
