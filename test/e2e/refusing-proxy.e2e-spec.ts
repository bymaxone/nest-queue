/**
 * @fileoverview Pins the refusing proxy fixture: it listens below the ephemeral range, refuses
 * connections while cut, and takes the same port again on restore. It needs no Redis, because
 * the cut and the restore are the proxy's own, not the server behind it.
 * @layer test/e2e
 */

import { connect } from 'node:net'

import { startRefusingProxy } from './fixtures/refusing-proxy'

/** The lowest port any supported operating system hands out as an ephemeral one is 32768. */
const EPHEMERAL_FLOOR = 32_768

/** A Redis URL the proxy never reaches in these cases: no client sends it a byte. */
const UNUSED_REDIS_URL = 'redis://127.0.0.1:6379'

const portOf = (url: string): number => Number(new URL(url).port)

/** Resolve with the outcome of one connection attempt: `connected`, or the error code. */
function attempt(port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => {
      socket.destroy()
      resolve('connected')
    })
    socket.once('error', (error: NodeJS.ErrnoException) => {
      resolve(error.code ?? 'error')
    })
  })
}

describe('E2E — the refusing proxy fixture', () => {
  it('listens below the ephemeral range, so a restore cannot meet a connection that took the port', async () => {
    const proxy = await startRefusingProxy(UNUSED_REDIS_URL)
    try {
      expect(portOf(proxy.url)).toBeLessThan(EPHEMERAL_FLOOR)
    } finally {
      proxy.cut()
    }
  })

  it('refuses while cut and accepts again on the same port after restore', async () => {
    const proxy = await startRefusingProxy(UNUSED_REDIS_URL)
    const port = portOf(proxy.url)
    try {
      expect(await attempt(port)).toBe('connected')
      proxy.cut()
      expect(await attempt(port)).toBe('ECONNREFUSED')
      await proxy.restore()
      expect(await attempt(port)).toBe('connected')
    } finally {
      proxy.cut()
    }
  })

  it('gives proxies started in one process different ports, cut or not', async () => {
    const first = await startRefusingProxy(UNUSED_REDIS_URL)
    first.cut()
    const second = await startRefusingProxy(UNUSED_REDIS_URL)
    try {
      expect(portOf(second.url)).not.toBe(portOf(first.url))
    } finally {
      second.cut()
    }
  })
})
