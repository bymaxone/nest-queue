/**
 * @fileoverview Unit tests for QueueEventsRegistry. BullMQ `QueueEvents` is
 * mocked so no real Redis connection is needed.
 * @layer server/services
 */

import { QueueEventsRegistry } from './queue-events-registry.service'
import type { ConnectionResolver } from './connection-resolver.service'
import type { ResolvedQueueOptions } from '../config/resolved-options'
import { Logger } from '@nestjs/common'
import { EventEmitter } from 'node:events'
import type { Redis } from 'ioredis'
import { present } from '../../../test/tooling/present'

/** Track instances created by the mocked constructor. */
const createdQueueEvents: MockQueueEventsInstance[] = []

type MockQueueEventsInstance = EventEmitter & {
  close: jest.MockedFunction<() => Promise<void>>
}

// Backed by a REAL EventEmitter, matching BullMQ's `QueueEvents`: emitting
// `'error'` with no listener must throw here exactly as it does in production,
// otherwise the regression these tests guard is invisible to them.
jest.mock('bullmq', () => ({
  QueueEvents: jest.fn().mockImplementation(() => {
    const instance = Object.assign(new EventEmitter(), {
      close: jest.fn<Promise<void>, []>().mockResolvedValue(undefined)
    }) as MockQueueEventsInstance
    createdQueueEvents.push(instance)
    return instance
  })
}))

/** The duplicate the registry takes: a real emitter, like an ioredis client. */
function fakeDuplicate(): EventEmitter & { status: string; disconnect: jest.Mock } {
  return Object.assign(new EventEmitter(), { status: 'ready', disconnect: jest.fn() })
}

function fakeRedis(duplicate = fakeDuplicate()): Redis {
  return { duplicate: jest.fn().mockReturnValue(duplicate) } as unknown as Redis
}

function fakeConnection(redis?: Redis): ConnectionResolver {
  return {
    getClient: jest.fn<Redis, []>().mockReturnValue(redis ?? fakeRedis())
  } as unknown as ConnectionResolver
}

/** Minimal resolved-options stub carrying just the key prefix. */
function fakeOptions(prefix = 'bull'): ResolvedQueueOptions {
  return { prefix } as unknown as ResolvedQueueOptions
}

beforeEach(() => {
  createdQueueEvents.length = 0
})

describe('QueueEventsRegistry.getOrCreate — the duplicated connection', () => {
  it('logs an error the duplicate emits instead of leaving it unhandled', () => {
    // BullMQ duplicates the connection it is given and never listens on the original, so without
    // a listener of its own an outage prints "[ioredis] Unhandled error event" to raw stderr.
    const lines = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const duplicate = fakeDuplicate()
    new QueueEventsRegistry(fakeConnection(fakeRedis(duplicate)), fakeOptions()).getOrCreate(
      'email'
    )

    expect(duplicate.listenerCount('error')).toBe(1)
    duplicate.emit('error', new Error('ECONNRESET'))

    expect(lines).toHaveBeenCalledWith({
      event: 'QUEUE_CLIENT_ERROR',
      message: 'Redis connection (queue events: email) emitted an error',
      role: 'queue events: email',
      err: new Error('ECONNRESET')
    })
    lines.mockRestore()
  })
})

describe('QueueEventsRegistry.getOrCreate', () => {
  it('creates a QueueEvents on first call and returns it', () => {
    // First call must instantiate and cache a QueueEvents for the queue.
    const registry = new QueueEventsRegistry(fakeConnection(), fakeOptions())
    const qe = registry.getOrCreate('email')
    expect(qe).toBeDefined()
    expect(createdQueueEvents).toHaveLength(1)
  })

  it('constructs QueueEvents with the duplicated connection', () => {
    // The QueueEvents must be bound to the library-duplicated connection (blocking
    // SUBSCRIBE needs maxRetriesPerRequest: null), not an empty/default options bag.
    const { QueueEvents: MockQueueEvents } = jest.requireMock<{ QueueEvents: jest.Mock }>('bullmq')
    const redis = fakeRedis()
    const registry = new QueueEventsRegistry(fakeConnection(redis), fakeOptions())
    registry.getOrCreate('email')
    const dup = present((redis.duplicate as jest.Mock).mock.results[0]).value as unknown
    expect(MockQueueEvents).toHaveBeenCalledWith('email', { connection: dup, prefix: 'bull' })
  })

  it('constructs QueueEvents with the configured key prefix', () => {
    // QueueEvents must watch the same prefixed keyspace the producer writes to;
    // a non-default prefix would otherwise silently drop every event.
    const { QueueEvents: MockQueueEvents } = jest.requireMock<{ QueueEvents: jest.Mock }>('bullmq')
    const registry = new QueueEventsRegistry(fakeConnection(), fakeOptions('tenant:events'))
    registry.getOrCreate('email')
    expect(MockQueueEvents).toHaveBeenCalledWith(
      'email',
      expect.objectContaining({ prefix: 'tenant:events' })
    )
  })

  it('disconnects the duplicated connection when QueueEvents constructor throws (no leak)', () => {
    // A failed QueueEvents construction must not leave a dangling Redis connection.
    const { QueueEvents: MockQueueEvents } = jest.requireMock<{
      QueueEvents: jest.Mock
    }>('bullmq')
    MockQueueEvents.mockImplementationOnce(() => {
      throw new Error('subscribe failed')
    })
    const redis = fakeRedis()
    const registry = new QueueEventsRegistry(fakeConnection(redis), fakeOptions())
    expect(() => registry.getOrCreate('email')).toThrow('subscribe failed')
    const dupResult = present((redis.duplicate as jest.Mock).mock.results[0]).value as {
      disconnect: jest.Mock
    }
    expect(dupResult.disconnect).toHaveBeenCalledTimes(1)
  })

  it('ends the client a failing QueueEvents had made from the duplicate before it threw', () => {
    // A constructor that duplicates its connection and then throws must leave neither one open,
    // whatever the order of the two steps in the installed BullMQ.
    const { QueueEvents: MockQueueEvents } = jest.requireMock<{
      QueueEvents: jest.Mock
    }>('bullmq')
    MockQueueEvents.mockImplementationOnce((_name: string, options: { connection: Redis }) => {
      options.connection.duplicate()
      throw new Error('subscribe failed')
    })
    const blocking = fakeDuplicate()
    const duplicate = Object.assign(fakeDuplicate(), { duplicate: jest.fn(() => blocking) })
    const registry = new QueueEventsRegistry(fakeConnection(fakeRedis(duplicate)), fakeOptions())

    expect(() => registry.getOrCreate('email')).toThrow('subscribe failed')

    expect(blocking.disconnect).toHaveBeenCalledTimes(1)
    expect(blocking.listenerCount('error')).toBe(1)
  })

  it('returns the same instance on subsequent calls (idempotent)', () => {
    // Idempotency is critical — no second Redis connection must be opened.
    const registry = new QueueEventsRegistry(fakeConnection(), fakeOptions())
    const first = registry.getOrCreate('email')
    const second = registry.getOrCreate('email')
    expect(first).toBe(second)
    expect(createdQueueEvents).toHaveLength(1)
  })

  it('creates separate instances for different queues', () => {
    // Each queue requires its own QueueEvents (and its own Redis connection).
    const registry = new QueueEventsRegistry(fakeConnection(), fakeOptions())
    const emailQe = registry.getOrCreate('email')
    const smsQe = registry.getOrCreate('sms')
    expect(emailQe).not.toBe(smsQe)
    expect(createdQueueEvents).toHaveLength(2)
  })
})

describe('QueueEventsRegistry.list / getAll', () => {
  it('list returns the names of queues with an open QueueEvents', () => {
    // list() surfaces which queues currently have a QueueEvents connection.
    const registry = new QueueEventsRegistry(fakeConnection(), fakeOptions())
    registry.getOrCreate('email')
    registry.getOrCreate('sms')
    expect(registry.list()).toEqual(expect.arrayContaining(['email', 'sms']))
  })

  it('getAll returns a ReadonlyMap of all QueueEvents', () => {
    // getAll() is used by the shutdown orchestrator.
    const registry = new QueueEventsRegistry(fakeConnection(), fakeOptions())
    registry.getOrCreate('email')
    const map = registry.getAll()
    expect(map.size).toBe(1)
    expect(map.has('email')).toBe(true)
  })
})

describe('QueueEventsRegistry.getConnections', () => {
  it('exposes the duplicated connection opened per queue', () => {
    // The shutdown orchestrator closes exactly these library-created connections.
    const registry = new QueueEventsRegistry(fakeConnection(), fakeOptions())
    registry.getOrCreate('email')
    registry.getOrCreate('sms')
    const connections = registry.getConnections()
    expect(connections.size).toBe(2)
    expect(connections.has('email')).toBe(true)
    expect(connections.has('sms')).toBe(true)
  })

  it('returns an empty map before any QueueEvents are created', () => {
    // With nothing observed there are no library-created connections to close.
    const registry = new QueueEventsRegistry(fakeConnection(), fakeOptions())
    expect(registry.getConnections().size).toBe(0)
  })

  it('survives an error emitted by a QueueEvents nobody subscribed to', () => {
    // BullMQ's QueueEvents extends EventEmitter, where emitting 'error' with no
    // listener THROWS. The library opens these connections itself, so without a
    // fallback listener a dropped socket becomes an uncaught exception in the
    // consumer's process.
    const registry = new QueueEventsRegistry(fakeConnection(), fakeOptions())
    const qe = registry.getOrCreate('email')
    const logSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    try {
      expect(() => {
        ;(qe as unknown as EventEmitter).emit('error', new Error('Connection is closed'))
      }).not.toThrow()
      expect(logSpy).toHaveBeenCalledWith({
        event: 'QUEUE_EMITTER_ERROR',
        message: 'QueueEvents for queue "email" emitted an error',
        kind: 'QueueEvents',
        queue: 'email',
        err: new Error('Connection is closed')
      })
    } finally {
      logSpy.mockRestore()
    }
  })
})
