/**
 * @fileoverview A TCP proxy in front of Redis whose cut REFUSES new connections, which a stopped
 * server behind a proxy does not: the listener is closed and every open socket is destroyed.
 * @layer test/e2e/fixtures
 */

import { connect, createServer, type Server, type Socket } from 'node:net'

/**
 * The lowest port the proxy may take. It sits below every operating system's ephemeral range
 * (Linux starts at 32768, macOS and Windows at 49152). While the proxy is cut it holds no socket,
 * and a port inside that range can be handed to any other connection opened meanwhile as its
 * local port, so listening on it again fails with EADDRINUSE. A port below the range cannot.
 */
const FIRST_PORT = 20_000

/** Ports each jest worker may use, so proxies in separate workers never pick the same one. */
const PORTS_PER_WORKER = 100

/** Ports this process has handed out; a cut proxy keeps its claim until the process ends. */
const claimed = new Set<number>()

/** The first port of this worker's slice, from jest's one-based worker id. */
function firstPortOfWorker(): number {
  const worker = Number(process.env.JEST_WORKER_ID ?? '1')
  return (
    FIRST_PORT +
    ((Number.isInteger(worker) && worker > 0 ? worker - 1 : 0) % 100) * PORTS_PER_WORKER
  )
}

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
 * Start a proxy to the Redis at `redisUrl` on a free local port below the ephemeral range, which
 * `restore` can bind again after a cut.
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
  let next = firstPortOfWorker()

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
      server.listen(port, '127.0.0.1', resolve)
    })

  // Only the first bind picks a port: it takes the first one of the worker's slice that this
  // process has not claimed and nothing else listens on. `restore` binds that port again as is.
  const end = firstPortOfWorker() + PORTS_PER_WORKER
  for (; port === 0 && next < end; next += 1) {
    if (claimed.has(next)) continue
    port = next
    try {
      await listen()
      claimed.add(port)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
      port = 0
    }
  }
  if (port === 0)
    throw new Error(`No free proxy port in ${String(firstPortOfWorker())}-${String(end - 1)}`)
  return {
    url: `redis://127.0.0.1:${String(port)}`,
    cut: (): void => {
      server.close()
      for (const socket of sockets) socket.destroy()
    },
    restore: listen
  }
}
