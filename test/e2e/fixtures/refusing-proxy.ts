/**
 * @fileoverview A TCP proxy in front of Redis whose cut REFUSES new connections, which a stopped
 * server behind a proxy does not: the listener is closed and every open socket is destroyed.
 * @layer test/e2e/fixtures
 */

import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'

/** A started proxy, with the cut and the restore of the Redis behind it. */
export interface RefusingProxy {
  /** The `redis://host:port` URL of the proxy. */
  url: string
  /** Close the listener and every open socket; a new connection is refused. */
  cut: () => void
  /** Listen again on the same port. */
  restore: () => Promise<void>
}

/**
 * Start a proxy to the Redis at `redisUrl` on a free local port.
 *
 * @param redisUrl - The `redis://host:port` URL to forward to.
 * @returns The proxy; call `cut` when done to release the port.
 * @example
 * const proxy = await startRefusingProxy(redis.url)
 * proxy.cut()
 * await proxy.restore()
 */
export async function startRefusingProxy(redisUrl: string): Promise<RefusingProxy> {
  const target = new URL(redisUrl)
  const sockets = new Set<Socket>()
  let server: Server
  let port = 0

  const forward = (client: Socket): void => {
    const upstream = connect(Number(target.port), target.hostname)
    for (const socket of [client, upstream]) {
      sockets.add(socket)
      socket.on('error', () => undefined)
      socket.on('close', () => sockets.delete(socket))
    }
    client.pipe(upstream).pipe(client)
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
  }

  const listen = (): Promise<void> =>
    new Promise((resolve, reject) => {
      server = createServer(forward)
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        port = (server.address() as AddressInfo).port
        resolve()
      })
    })

  await listen()
  return {
    url: `redis://127.0.0.1:${String(port)}`,
    cut: (): void => {
      server.close()
      for (const socket of sockets) socket.destroy()
    },
    restore: listen
  }
}
