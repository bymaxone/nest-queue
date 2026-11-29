/**
 * @fileoverview Unit tests for the error listeners the connection resolver keeps on the clients it
 * owns once startup is over, and for the host-supplied client it leaves alone.
 * @layer server/services
 */

import { loggedEvents } from '../utils/log-lines'
import { EventEmitter } from 'node:events'
import { Logger } from '@nestjs/common'
import type { Redis } from 'ioredis'
import { ConnectionResolver } from './connection-resolver.service'
import { QueueException } from '../errors/queue-exception'
import type { BymaxQueueModuleOptions } from '../interfaces/queue-module-options.interface'

const redisConstructor = jest.fn<Redis, unknown[]>()

jest.mock('ioredis', () => ({
  AbstractConnector: jest.requireActual<{ AbstractConnector: unknown }>('ioredis')
    .AbstractConnector,
  Redis: jest.fn().mockImplementation((...args: unknown[]): Redis => redisConstructor(...args))
}))

/** A controllable fake ioredis client driving the resolver's event paths. */
class FakeRedis extends EventEmitter {
  status: string
  readonly options: { maxRetriesPerRequest?: number | null }
  readonly duplicate = jest.fn()
  readonly disconnect = jest.fn()
  readonly quit = jest.fn<Promise<'OK'>, []>().mockResolvedValue('OK')

  constructor(status = 'connecting', maxRetriesPerRequest: number | null = null) {
    super()
    this.status = status
    this.options = { maxRetriesPerRequest }
  }
}

/** Cast a fake to the Redis type for the resolver under test. */
function asRedis(fake: FakeRedis): Redis {
  return fake as unknown as Redis
}

/** Build module options for a given connection config. */
function optionsWith(connection: BymaxQueueModuleOptions['connection']): BymaxQueueModuleOptions {
  return { connection }
}

describe('ConnectionResolver — error events after startup', () => {
  beforeEach(() => {
    redisConstructor.mockReset()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('logs an outage on the owned client through the module logger instead of leaving it unhandled', async () => {
    // Once the client is ready the startup listeners are gone; an outage 6 s long produced six
    // "[ioredis] Unhandled error event" lines on raw stderr, outside the structured logger.
    const lines = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const client = new FakeRedis('ready', null)
    redisConstructor.mockReturnValue(asRedis(client))
    await new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' })).init()

    client.emit('error', new Error('ECONNREFUSED'))
    client.emit('error', new Error('ECONNREFUSED'))

    const refused = {
      event: 'QUEUE_CLIENT_ERROR',
      message: 'Redis connection (owned) emitted an error',
      role: 'owned',
      err: new Error('ECONNREFUSED')
    }
    expect(loggedEvents(lines)).toEqual([refused, refused])
  })

  it('attaches the logger when the client is created, before startup can fail', async () => {
    // A client that never reaches ready still emits errors while it retries; the listener must
    // already be there when init rejects and the caller drops the resolver.
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))
    const init = new ConnectionResolver({
      connection: { url: 'redis://localhost:6379' },
      connectionReadyTimeoutMs: 1
    }).init()

    await expect(init).rejects.toBeInstanceOf(QueueException)
    expect(client.listenerCount('error')).toBe(1)
  })

  it('adds no listener to a host-supplied client, and guards only its own probe', async () => {
    // The host owns its client's error handling; the library only owns the probe it duplicates.
    const probe = new FakeRedis('ready', null)
    const client = new FakeRedis('ready', 20)
    client.duplicate.mockReturnValue(asRedis(probe))
    const lines = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    await new ConnectionResolver(optionsWith({ client: asRedis(client) })).init()

    expect(client.listenerCount('error')).toBe(0)
    expect(probe.listenerCount('error')).toBe(1)
    // A late error on the probe is the library's to report, under its own label.
    probe.emit('error', new Error('ECONNRESET'))
    expect(lines).toHaveBeenCalledWith({
      event: 'QUEUE_CLIENT_ERROR',
      message: 'Redis connection (probe) emitted an error',
      role: 'probe',
      err: new Error('ECONNRESET')
    })
  })
})
