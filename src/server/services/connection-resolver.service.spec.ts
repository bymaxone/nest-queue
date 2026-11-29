/**
 * @fileoverview Unit tests for the dual-mode connection resolver.
 * @layer server/services
 */

import { loggedEvents } from '../utils/log-lines'
import { EventEmitter } from 'node:events'
import { inspect } from 'node:util'
import { Logger } from '@nestjs/common'
import type { Redis } from 'ioredis'
import { GuardedConnector } from '../connection/guarded-connector'
import { ConnectionResolver } from './connection-resolver.service'
import { QueueException } from '../errors/queue-exception'
import { redactRedisError } from '../utils/redact-redis-error'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'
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

describe('ConnectionResolver — Mode A (bring your own client)', () => {
  it('adopts a ready client and validates the duplicated probe', async () => {
    // The BYO client is used as-is; the probe confirms the null override applies.
    const probe = new FakeRedis('ready', null)
    const client = new FakeRedis('ready', 20)
    client.duplicate.mockReturnValue(asRedis(probe))

    const resolver = new ConnectionResolver(optionsWith({ client: asRedis(client) }))
    await resolver.init()

    expect(resolver.getMode()).toBe('mode-a-byo')
    expect(resolver.getClient()).toBe(asRedis(client))
    expect(resolver.isOwned()).toBe(false)
    expect(probe.disconnect).toHaveBeenCalledTimes(1)
  })

  // A shared client with `maxRetriesPerRequest: null` makes every producer call wait for as long as
  // the outage lasts. The library cannot change a client it does not own, so it says so at boot.
  it('warns once at boot when the shared client retries forever, without a value', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const probe = new FakeRedis('ready', null)
    const client = new FakeRedis('ready', null)
    client.duplicate.mockReturnValue(asRedis(probe))

    await new ConnectionResolver(optionsWith({ client: asRedis(client) })).init()

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toEqual({
      event: 'QUEUE_UNBOUNDED_RETRIES',
      message:
        'The shared client has maxRetriesPerRequest: null, so a command issued while Redis is ' +
        'unreachable stays queued in the client for as long as the outage lasts. QueueService calls ' +
        'are bounded by enqueueTimeoutMs and the caller is released, but the command is not ' +
        'cancelled. Give the client a finite limit to fail fast.'
    })
    warn.mockRestore()
  })

  it('does not warn when the shared client has a finite retry limit', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const probe = new FakeRedis('ready', null)
    const client = new FakeRedis('ready', 20)
    client.duplicate.mockReturnValue(asRedis(probe))

    await new ConnectionResolver(optionsWith({ client: asRedis(client) })).init()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('rejects an ended client with CONNECTION_INVALID', async () => {
    // An unusable client must fail fast before any work is attempted.
    const client = new FakeRedis('end', null)
    const resolver = new ConnectionResolver(optionsWith({ client: asRedis(client) }))

    await expect(resolver.init()).rejects.toBeInstanceOf(QueueException)
    expect(client.duplicate).not.toHaveBeenCalled()
  })

  it('fails fast and disconnects the probe when the duplicate ignores the override', async () => {
    // A wrapper that drops the override leaves a non-null value — must throw.
    const probe = new FakeRedis('ready', 20)
    const client = new FakeRedis('ready', 20)
    client.duplicate.mockReturnValue(asRedis(probe))

    const resolver = new ConnectionResolver(optionsWith({ client: asRedis(client) }))

    await expect(resolver.init()).rejects.toBeInstanceOf(QueueException)
    expect(probe.disconnect).toHaveBeenCalledTimes(1)
  })

  it('does not touch the client on destroy', async () => {
    // The library never closes a connection it does not own.
    const probe = new FakeRedis('ready', null)
    const client = new FakeRedis('ready', 20)
    client.duplicate.mockReturnValue(asRedis(probe))

    const resolver = new ConnectionResolver(optionsWith({ client: asRedis(client) }))
    await resolver.init()
    await resolver.teardown()

    expect(client.quit).not.toHaveBeenCalled()
    expect(client.disconnect).not.toHaveBeenCalled()
  })
})

describe('ConnectionResolver — Mode B (library-owned)', () => {
  beforeEach(() => {
    redisConstructor.mockReset()
  })

  it('opens a client from a URL and resolves when it becomes ready', async () => {
    // The URL arm passes options through with lazyConnect disabled.
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver(
      optionsWith({ url: 'redis://localhost:6379', options: { db: 1 } })
    )
    const init = resolver.init()
    client.status = 'ready'
    client.emit('ready')
    await init

    expect(redisConstructor).toHaveBeenCalledWith('redis://localhost:6379', {
      db: 1,
      lazyConnect: false,
      commandTimeout: 5000,
      disconnectTimeout: 1,
      enableOfflineQueue: false,
      Connector: GuardedConnector
    })
    expect(resolver.getMode()).toBe('mode-b-owned')
    expect(resolver.isOwned()).toBe(true)
    // The ready handler resolves the race; cleanup detaches the startup listeners. The one
    // listener left is the persistent logger: without it every later outage reaches ioredis with
    // no handler and is printed to raw stderr.
    expect(client.listenerCount('ready')).toBe(0)
    expect(client.listenerCount('error')).toBe(1)
  })

  it('opens a client from options only', async () => {
    // The options-only arm constructs Redis with a single object argument.
    const client = new FakeRedis('ready', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver(
      optionsWith({ options: { host: 'localhost', port: 6379 } })
    )
    await resolver.init()

    expect(redisConstructor).toHaveBeenCalledWith({
      host: 'localhost',
      port: 6379,
      lazyConnect: false,
      commandTimeout: 5000,
      disconnectTimeout: 1,
      enableOfflineQueue: false,
      Connector: GuardedConnector
    })
  })

  // The producer connection must neither hang on a frozen Redis nor buffer without bound while
  // Redis is down; both are policies of the connection the library opens, never of a BYO client.
  it.each([
    ['the module option', { commandTimeoutMs: 2000 }, undefined, 2000],
    ['the ioredis option, which wins over the module option', { commandTimeoutMs: 2000 }, 777, 777]
  ])('sets the owned command timeout from %s', async (_label, moduleOpts, ioOpt, expected) => {
    const client = new FakeRedis('ready', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver({
      connection: {
        url: 'redis://localhost:6379',
        ...(ioOpt === undefined ? {} : { options: { commandTimeout: ioOpt } })
      },
      ...moduleOpts
    })
    await resolver.init()

    const passed = redisConstructor.mock.calls[0]?.[1] as Record<string, unknown>
    expect(passed.commandTimeout).toBe(expected)
  })

  it('keeps an offline queue the consumer asked for explicitly', async () => {
    const client = new FakeRedis('ready', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver(
      optionsWith({ url: 'redis://localhost:6379', options: { enableOfflineQueue: true } })
    )
    await resolver.init()

    const passed = redisConstructor.mock.calls[0]?.[1] as Record<string, unknown>
    expect(passed.enableOfflineQueue).toBe(true)
  })

  it('resolves immediately when the client is already ready', async () => {
    // A ready client skips the event race entirely.
    const client = new FakeRedis('ready', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' }))
    await expect(resolver.init()).resolves.toBeUndefined()
    expect(redisConstructor).toHaveBeenCalledWith('redis://localhost:6379', {
      lazyConnect: false,
      commandTimeout: 5000,
      disconnectTimeout: 1,
      enableOfflineQueue: false,
      Connector: GuardedConnector
    })
  })

  it('rejects with CONNECTION_TIMEOUT when ready never arrives', async () => {
    // The timeout guards against a Redis that never reaches ready.
    jest.useFakeTimers()
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver({
      connection: { url: 'redis://localhost:6379', options: {} },
      connectionReadyTimeoutMs: 1000
    })
    const init = resolver.init()
    const assertion = expect(init).rejects.toBeInstanceOf(QueueException)
    jest.advanceTimersByTime(1000)
    await assertion
    jest.useRealTimers()
  })

  it('detaches both listeners once the ready timeout fires', async () => {
    // A timed-out startup must not leave 'ready'/'error' subscriptions on a client the
    // caller may still hold, or a late event would run handlers for a settled attempt.
    jest.useFakeTimers()
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver({
      connection: { url: 'redis://localhost:6379', options: {} },
      connectionReadyTimeoutMs: 1000
    })
    const init = resolver.init()
    const assertion = expect(init).rejects.toBeInstanceOf(QueueException)
    jest.advanceTimersByTime(1000)
    await assertion

    expect(client.listenerCount('ready')).toBe(0)
    expect(client.listenerCount('error')).toBe(1)
    jest.useRealTimers()
  })

  it('cancels the ready timeout once the client becomes ready', async () => {
    // The timeout timer is armed before the event race; a client that wins the race must
    // disarm it so no pending timer keeps the process alive for the rest of the budget.
    jest.useFakeTimers()
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver({
      connection: { url: 'redis://localhost:6379', options: {} },
      connectionReadyTimeoutMs: 1000
    })
    const init = resolver.init()
    // Heard now, so an assertion that fails before the await cannot leave a rejection unhandled.
    void init.catch(() => undefined)
    expect(jest.getTimerCount()).toBe(1)
    client.emit('ready')
    await init

    expect(jest.getTimerCount()).toBe(0)
    jest.useRealTimers()
  })

  it('keeps waiting through a connection error and resolves when the client becomes ready', async () => {
    // A Redis that is restarting refuses a connection before it accepts one; ioredis emits an
    // error per refused attempt and keeps retrying, so the first error is not the end of the
    // startup budget.
    jest.useFakeTimers()
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver({
      connection: { url: 'redis://localhost:6379' },
      connectionReadyTimeoutMs: 3000
    })
    const init = resolver.init()
    const outcome = init.then(
      () => 'resolved',
      () => 'rejected'
    )
    client.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    jest.advanceTimersByTime(1000)
    await Promise.resolve()
    client.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    jest.advanceTimersByTime(1000)
    client.status = 'ready'
    client.emit('ready')

    await expect(outcome).resolves.toBe('resolved')
    expect(client.disconnect).not.toHaveBeenCalled()
    // Cleanup detaches the startup listeners; only the persistent logger stays.
    expect(client.listenerCount('ready')).toBe(0)
    expect(client.listenerCount('error')).toBe(1)
    jest.useRealTimers()
  })

  it('rejects with CONNECTION_TIMEOUT carrying only the budget, with the last error as cause, and disconnects the client', async () => {
    // The budget ends with the last transient error's code; the message, which can name the
    // host, never reaches the exception. The owned client is closed so it stops reconnecting.
    jest.useFakeTimers()
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver({
      connection: { url: 'redis://:s3cr3t@db.internal:6379' },
      connectionReadyTimeoutMs: 3000
    })
    const init = resolver.init()
    const failure = init.then(
      () => undefined,
      (err: unknown) => err
    )
    client.emit(
      'error',
      Object.assign(new Error('connect ECONNREFUSED db.internal:6379'), { code: 'ECONNREFUSED' })
    )
    jest.advanceTimersByTime(3000)
    const err = await failure

    expect(err).toBeInstanceOf(QueueException)
    expect((err as QueueException).getResponse()).toEqual({
      error: {
        code: QUEUE_ERROR_CODES.CONNECTION_TIMEOUT,
        message: 'Redis connection timeout',
        details: { timeoutMs: 3000 }
      }
    })
    expect(JSON.stringify(err)).not.toContain('s3cr3t')
    expect(JSON.stringify((err as QueueException).getResponse())).not.toContain('db.internal')
    expect(client.disconnect).toHaveBeenCalledTimes(1)
    jest.useRealTimers()
  })

  it('rejects at once, and disconnects, when the server refuses the credentials', async () => {
    // A reply error (WRONGPASS, NOAUTH) will not change by waiting, so it ends the startup
    // instead of spending the whole budget.
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' }))
    const init = resolver.init()
    const failure = init.then(
      () => undefined,
      (err: unknown) => err
    )
    const reply = new Error('WRONGPASS invalid username-password pair')
    reply.name = 'ReplyError'
    client.emit('error', reply)
    const err = await failure

    expect(err).toBeInstanceOf(QueueException)
    expect((err as QueueException).getResponse()).toMatchObject({
      error: {
        code: QUEUE_ERROR_CODES.CONNECTION_INVALID,
        details: {}
      }
    })
    expect(client.disconnect).toHaveBeenCalledTimes(1)
  })

  // The cause of a failed startup (a socket code, the refusal of a credential) is the backing
  // service's state and stays out of the response body: it is in the exception's `cause` and in the
  // log line the client's error listener writes.
  describe('the response of a failed startup carries no error code', () => {
    const CODES =
      /ECONN\w*|ENOTFOUND|EPIPE|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EACCES|WRONGPASS|NOAUTH/

    /** Run a startup in which the client raises `error`, then ends or runs out of budget. */
    async function failure(error: unknown, how: 'end' | 'budget'): Promise<QueueException> {
      jest.useFakeTimers()
      const client = new FakeRedis('connecting', null)
      redisConstructor.mockReturnValue(asRedis(client))
      const init = new ConnectionResolver({
        connection: { url: 'redis://localhost:6379' },
        connectionReadyTimeoutMs: 1000
      })
        .init()
        .then(
          () => undefined,
          (err: unknown) => err
        )
      client.emit('error', error)
      if (how === 'end') client.emit('end')
      else jest.advanceTimersByTime(1000)
      const err = (await init) as QueueException
      jest.useRealTimers()
      return err
    }

    const refused = (): Error =>
      Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:6379'), { code: 'ECONNREFUSED' })
    const reply = (): Error =>
      Object.assign(new Error('WRONGPASS invalid username-password pair'), { name: 'ReplyError' })

    it.each([
      [
        'the startup budget ends after a refused connection',
        refused(),
        'budget',
        { timeoutMs: 1000 },
        503,
        QUEUE_ERROR_CODES.CONNECTION_TIMEOUT
      ],
      [
        'the server refuses the credentials',
        reply(),
        'end',
        {},
        500,
        QUEUE_ERROR_CODES.CONNECTION_INVALID
      ],
      [
        'the client ends after a refused connection',
        refused(),
        'end',
        { operation: 'connect', reason: 'unavailable' },
        503,
        QUEUE_ERROR_CODES.CONNECTION_TIMEOUT
      ],
      [
        'the client ends after the ready check timed out',
        new Error('Command timed out'),
        'end',
        { operation: 'connect', reason: 'unavailable' },
        503,
        QUEUE_ERROR_CODES.CONNECTION_TIMEOUT
      ],
      [
        'the client ends after a code outside the network set',
        Object.assign(new Error('boom'), { code: 'EACCES' }),
        'end',
        {},
        500,
        QUEUE_ERROR_CODES.CONNECTION_INVALID
      ]
    ] as const)(
      'when %s: the status, the exact details, no code in the body, what the redaction leaves of the error as cause',
      async (_label, error, how, details, status, code) => {
        const err = await failure(error, how)

        const response = err.getResponse() as { error: { code: string; details: unknown } }
        expect(err.getStatus()).toBe(status)
        expect(response.error.code).toBe(code)
        expect(response.error.details).toStrictEqual(details)
        expect(JSON.stringify(response)).not.toMatch(CODES)
        expect(err.cause).toBe(redactRedisError(error))
      }
    )
  })

  it('survives an error event that carries no error object', async () => {
    // A listener must not throw on `null` or `undefined`, or the failure would surface from `emit`.
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))
    const init = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' })).init()
    // Heard now, so an assertion that fails before the await cannot leave a rejection unhandled.
    void init.catch(() => undefined)

    expect(() => client.emit('error', null)).not.toThrow()
    expect(() => client.emit('error', undefined)).not.toThrow()
    client.emit('ready')

    await expect(init).resolves.toBeUndefined()
  })

  it('leaves the end listeners as it found them once the client is ready', async () => {
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))
    const before = client.listenerCount('end')
    const init = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' })).init()
    // Heard now, so an assertion that fails before the await cannot leave a rejection unhandled.
    void init.catch(() => undefined)
    expect(client.listenerCount('end')).toBe(before + 1)
    client.emit('ready')
    await init

    expect(client.listenerCount('end')).toBe(before)
  })

  it('rejects at once, and disconnects, when the client gives up reconnecting', async () => {
    // A `retryStrategy` that returns null ends the client: waiting for `ready` after `end`
    // would only spend the budget.
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' }))
    const init = resolver.init()
    const failure = init.then(
      () => undefined,
      (err: unknown) => err
    )
    client.emit('end')
    const turn = new Promise((resolve) => setImmediate(resolve, 'still pending'))
    const err = await Promise.race([failure, turn])

    expect(err).not.toBe('still pending')
    expect(err).toBeInstanceOf(QueueException)
    expect((err as QueueException).getResponse()).toMatchObject({
      error: { code: QUEUE_ERROR_CODES.CONNECTION_INVALID }
    })
    // No error was recorded, so nothing says Redis was unreachable: only our own disconnect ends a
    // client that way, and a retry cannot change it.
    expect((err as QueueException).getStatus()).toBe(500)
    // There was no error to keep, so the exception has no cause at all.
    expect('cause' in (err as QueueException)).toBe(false)
    expect(client.disconnect).toHaveBeenCalledTimes(1)
  })

  describe('an ended client, by the last error it recorded', () => {
    /** Run a startup whose client raises `error` and then ends; the exception it rejects with. */
    async function endedAfter(error: unknown): Promise<QueueException> {
      const client = new FakeRedis('connecting', null)
      redisConstructor.mockReturnValue(asRedis(client))
      const init = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' }))
        .init()
        .then(
          () => undefined,
          (err: unknown) => err
        )
      client.emit('error', error)
      client.emit('end')
      return (await init) as QueueException
    }

    // `localhost` resolves to two addresses, so Node raises one AggregateError that carries the
    // code of its attempts and has an empty message: the code is the only thing to read.
    it('is unavailable (503) for the AggregateError a host with several addresses raises', async () => {
      const err = await endedAfter(
        Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' })
      )

      expect(err.getStatus()).toBe(503)
      expect(err.getResponse()).toMatchObject({
        error: {
          code: QUEUE_ERROR_CODES.CONNECTION_TIMEOUT,
          details: { operation: 'connect', reason: 'unavailable' }
        }
      })
    })

    it.each([
      'ECONNREFUSED',
      'ECONNRESET',
      'ETIMEDOUT',
      'EPIPE',
      'ENOTFOUND',
      'EAI_AGAIN',
      'EHOSTUNREACH',
      'ENETUNREACH'
    ])('is unavailable (503) for the network code %s', async (code) => {
      const err = await endedAfter(Object.assign(new Error(`connect ${code}`), { code }))

      expect(err.getStatus()).toBe(503)
    })

    it('is unavailable (503) for the command timeout of the ready check, which has no code', async () => {
      const err = await endedAfter(new Error('Command timed out'))

      expect(err.getStatus()).toBe(503)
      expect((err.cause as Error).message).toBe('Command timed out')
    })

    it.each([
      ['a code outside the network set', Object.assign(new Error('boom'), { code: 'EACCES' })],
      ['an error with no code and another message', new Error('Connection is closed.')],
      ['an error event with no error object', null],
      ['a thrown string', 'a thrown string']
    ])('stays CONNECTION_INVALID (500) for %s', async (_label, error) => {
      const err = await endedAfter(error)

      expect(err.getStatus()).toBe(500)
      expect(err.getResponse()).toMatchObject({
        error: { code: QUEUE_ERROR_CODES.CONNECTION_INVALID }
      })
    })
  })

  it('quits the owned client on destroy', async () => {
    // Graceful shutdown flushes pending commands via quit().
    const client = new FakeRedis('ready', null)
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' }))
    await resolver.init()
    await resolver.teardown()

    expect(client.quit).toHaveBeenCalledTimes(1)
  })

  it('falls back to disconnect when quit rejects', async () => {
    // If quit fails, force the socket closed so the process can exit.
    const client = new FakeRedis('ready', null)
    client.quit.mockRejectedValue(new Error('already closed'))
    redisConstructor.mockReturnValue(asRedis(client))

    const resolver = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' }))
    await resolver.init()
    await resolver.teardown()

    expect(client.disconnect).toHaveBeenCalledTimes(1)
  })
})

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

describe('ConnectionResolver — uninitialized access', () => {
  it('throws when getClient is called before init', () => {
    // Defensive guard: the client accessor must not return undefined.
    const resolver = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' }))
    expect(() => resolver.getClient()).toThrow(QueueException)
  })

  it('throws when getMode is called before init', () => {
    // Defensive guard: the mode accessor must not return undefined.
    const resolver = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' }))
    expect(() => resolver.getMode()).toThrow(QueueException)
  })

  it('does nothing on destroy when never initialized', async () => {
    // Destroying an uninitialized resolver is a safe no-op.
    const resolver = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' }))
    await expect(resolver.teardown()).resolves.toBeUndefined()
  })
})

/** Read the structured details of a thrown/ rejected QueueException. */
function detailsOf(err: unknown): Record<string, unknown> {
  return ((err as QueueException).getResponse() as { error: { details: Record<string, unknown> } })
    .error.details
}

describe('ConnectionResolver — exception details', () => {
  beforeEach(() => {
    redisConstructor.mockReset()
  })

  it('reports "not initialized" from getClient and getMode before init', () => {
    // The defensive accessors carry a precise reason, not a bare error.
    const resolver = new ConnectionResolver(optionsWith({ url: 'redis://localhost:6379' }))
    let clientErr: unknown
    let modeErr: unknown
    try {
      resolver.getClient()
    } catch (err) {
      clientErr = err
    }
    try {
      resolver.getMode()
    } catch (err) {
      modeErr = err
    }
    expect(detailsOf(clientErr).reason).toBe('not initialized')
    expect(detailsOf(modeErr).reason).toBe('not initialized')
  })

  it('reports the client status when a BYO client is unusable', async () => {
    // The CONNECTION_INVALID detail surfaces the offending status.
    const client = new FakeRedis('end', null)
    const resolver = new ConnectionResolver(optionsWith({ client: asRedis(client) }))
    try {
      await resolver.init()
      throw new Error('expected init to reject')
    } catch (err) {
      expect(detailsOf(err).status).toBe('end')
    }
  })

  it('reports the configured timeout on CONNECTION_TIMEOUT', async () => {
    // The timeout detail echoes the configured ready-timeout for diagnosis.
    jest.useFakeTimers()
    const client = new FakeRedis('connecting', null)
    redisConstructor.mockReturnValue(asRedis(client))
    const resolver = new ConnectionResolver({
      connection: { url: 'redis://localhost:6379' },
      connectionReadyTimeoutMs: 1234
    })
    const init = resolver.init()
    const assertion = init.catch((err: unknown) => {
      expect(detailsOf(err).timeoutMs).toBe(1234)
    })
    jest.advanceTimersByTime(1234)
    await assertion
    jest.useRealTimers()
  })
  it('keeps the client and the module options out of every serialization path', () => {
    // The resolver is injected into QueueService, WorkerRegistry,
    // QueueEventsRegistry and QueueLifecycle. It holds the consumer's module
    // options — whose `url` carries the Redis password inline — and an ioredis
    // instance, which carries `options.password` as a plain field. Both were
    // reachable by walking a service that holds the resolver, which is what a
    // structured logger or an error reporter does when it renders one.
    const secret = 'r3d1sPassw0rd-canary'
    const client = new FakeRedis('ready')
    redisConstructor.mockReturnValue(asRedis(client))
    const resolver = new ConnectionResolver({
      connection: { url: `redis://default:${secret}@127.0.0.1:6379` }
    })

    expect(Object.keys(resolver)).not.toContain('client')
    expect(Object.keys(resolver)).not.toContain('options')
    expect(JSON.stringify(resolver)).not.toContain(secret)
    expect(inspect(resolver, { depth: null, showHidden: true })).not.toContain(secret)
  })
})
