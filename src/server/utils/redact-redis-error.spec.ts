/**
 * @fileoverview Unit tests for what the library passes on of an error Redis answered a command with.
 * Each value is shaped as ioredis shapes it; nothing but the reply code may remain of it.
 * @layer server/utils
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { ReplyError } from 'ioredis'
import { REDIS_FAILURE_MESSAGE, redactRedisError, redisFailure } from './redact-redis-error'

const SECRET = 'dummy-secret-6f1c'

const Reply = ReplyError as new (message: string) => Error

/** A reply with the command ioredis hangs on it. */
function reply(message: string): Error {
  return Object.assign(new Reply(message), { command: { name: 'auth', args: [SECRET] } })
}

/** Everything a logger or a serialiser can reach of a value. */
function visible(value: unknown): string {
  const error = value as Error
  return JSON.stringify([error, error.message, error.name, error.stack, error.cause])
}

/** A `cause` chain of `length` errors that ends at `end`. */
function chain(length: number, end: Error = new Error('end')): Error {
  let head = end
  for (let index = 1; index < length; index += 1) head = new Error('link', { cause: head })
  return head
}

describe('redactRedisError', () => {
  it('says in its replacement what is not kept', () => {
    expect(redactRedisError(reply('ERR x'))).toMatchObject({
      message: 'A Redis command failed; the reply text and the command are not kept'
    })
  })

  it.each([
    ['WRONGPASS invalid username-password pair', 'WRONGPASS'],
    [`ERR unknown command 'AUTH', with args beginning with: '${SECRET}' `, 'ERR'],
    [`NOPERM ${SECRET}`, 'NOPERM'],
    ['OOM', 'OOM'],
    ['NOSCRIPT_2 no matching script', 'NOSCRIPT_2']
  ])('keeps only the code of %s', (message, code) => {
    const kept = redactRedisError(reply(message)) as Error & { code?: string }

    expect(kept.name).toBe('RedisCommandError')
    expect(kept.message).toBe(REDIS_FAILURE_MESSAGE)
    expect(kept.code).toBe(code)
    expect(Object.keys(kept).sort()).toEqual(['code', 'name'])
    expect(visible(kept)).not.toContain(SECRET)
  })

  it.each([
    ['text that starts in lower case', `wrong ${SECRET}`],
    ['a word that only starts upper case', `Command ${SECRET}`],
    ['a code run into other text', `ERR:${SECRET}`],
    ['a word longer than a code', `${'A'.repeat(33)} ${SECRET}`],
    ['an empty message', '']
  ])('gives no code to %s', (_label, message) => {
    const kept = redactRedisError(reply(message)) as Error

    expect(Object.keys(kept)).toEqual(['name'])
    expect(visible(kept)).not.toContain(SECRET)
  })

  it('takes the code the error already has before the first word of its message', () => {
    const coded = Object.assign(reply('ERR syntax'), { code: 'EXECABORT' })

    expect(redactRedisError(coded)).toMatchObject({ code: 'EXECABORT' })
  })

  it('reads no code from a `code` of another shape, and falls back to the message', () => {
    const coded = Object.assign(reply('ERR syntax'), { code: SECRET })

    expect(redactRedisError(coded)).toMatchObject({ code: 'ERR' })
  })

  it.each<[string, unknown]>([
    ['a reply with no command', new Reply(`ERR ${SECRET}`)],
    [
      'a command aborted with the connection',
      Object.assign(new Error('Command aborted due to connection close'), {
        command: { name: 'set', args: [SECRET] }
      })
    ],
    [
      'an aborted transaction',
      Object.assign(new Error(`EXECABORT ${SECRET}`), { previousErrors: [] })
    ],
    ['a reply in a cause', new Error(SECRET, { cause: reply('ERR x') })],
    ['a reply two causes down', chain(3, reply(`ERR ${SECRET}`))],
    ['a reply in an aggregate', new AggregateError([new Error('a'), reply(`ERR ${SECRET}`)])],
    ['a chain too long to read', chain(17)]
  ])('replaces %s', (_label, value) => {
    const kept = redactRedisError(value) as Error

    expect(kept).not.toBe(value)
    expect(kept.message).toBe(REDIS_FAILURE_MESSAGE)
    expect(visible(kept)).not.toContain(SECRET)
  })

  it('reads no code from a `code` that is not text, however it would print', () => {
    const coded = Object.assign(reply('wrong'), { code: { toString: () => 'DUMMYPAYLOAD7' } })

    expect(Object.keys(redactRedisError(coded) as Error)).toEqual(['name'])
  })

  it('looks at no more than the errors a chain of sixteen holds when one ends in null', () => {
    const end = Object.assign(new Error('end'), { lastNodeError: null })
    const value = chain(16, end)

    expect(redactRedisError(value)).toBe(value)
  })

  it('replaces an error that is its own cause', () => {
    const loop = new Error('loop')
    loop.cause = loop

    expect(redactRedisError(loop)).toMatchObject({ name: 'RedisCommandError' })
  })

  it('replaces a value whose members cannot be read', () => {
    const value = {
      get cause(): never {
        throw new Error(SECRET)
      },
      get message(): never {
        throw new Error(SECRET)
      }
    }

    const kept = redactRedisError(value) as Error

    expect(Object.keys(kept)).toEqual(['name'])
    expect(visible(kept)).not.toContain(SECRET)
  })

  it.each<[string, unknown]>([
    ['a refused connection', Object.assign(new Error('connect'), { code: 'ECONNREFUSED' })],
    ['a timeout of the driver', new Error('Command timed out')],
    ['a chain of sixteen', chain(16)],
    ['an error with a command of another shape', Object.assign(new Error('x'), { command: 'ls' })],
    ['an error with a null command', Object.assign(new Error('x'), { command: null })],
    ['an aggregate with no reply', new AggregateError([new Error('a')])],
    ['an object whose errors is not a list', { errors: 'none' }],
    ['a string', 'text'],
    ['a number', 1],
    ['null', null],
    ['undefined', undefined],
    [
      'an object whose name cannot be read',
      {
        get name(): never {
          throw new Error('name failed')
        }
      }
    ]
  ])('returns %s as it is', (_label, value) => {
    expect(redactRedisError(value)).toBe(value)
  })

  it('gives one replacement for one error, however often it is reported', () => {
    const refused = reply('ERR x')

    expect(redactRedisError(refused)).toBe(redactRedisError(refused))
    expect(redisFailure(refused)).toBe(redactRedisError(refused))
    expect(redactRedisError(reply('ERR x'))).not.toBe(redactRedisError(refused))
  })

  it.each<[unknown]>([[null], ['text'], [undefined]])(
    'stands for %p with a replacement of its own',
    (value) => {
      const first = redisFailure(value)

      expect(first.message).toBe(REDIS_FAILURE_MESSAGE)
      expect(redisFailure(value)).not.toBe(first)
    }
  )
})

const SENTINEL = 'All sentinels are unreachable; the text of the last error is not kept'
const QUEUE_STATE = 'Command queue state error; the text of the last reply is not kept'
const NEXT_ITERATION = 'A job scheduler iteration was not added; the text of the cause is not kept'
const SENTINEL_CONNECT = 'A sentinel could not be reached; the text of the error is not kept'
const REDIRECTIONS = 'Too many Cluster redirections; the text of the last error is not kept'

/** A file of an installed package, found from its manifest. */
function installed(name: string, file: string): string {
  return readFileSync(join(dirname(require.resolve(`${name}/package.json`)), file), 'utf8')
}

describe('redactRedisError, on an error built out of another error’s text', () => {
  it.each<[string, string, string, string | undefined]>([
    [
      'sentinels that retry',
      `All sentinels are unreachable. Retrying from scratch after 10ms. Last error: ERR ${SECRET}`,
      SENTINEL,
      'ERR'
    ],
    [
      'sentinels that gave up',
      `All sentinels are unreachable and retry is disabled. Last error: WRONGPASS ${SECRET}`,
      SENTINEL,
      'WRONGPASS'
    ],
    [
      'sentinels with text of no code',
      `All sentinels are unreachable and retry is disabled. Last error: wrong ${SECRET}`,
      SENTINEL,
      undefined
    ],
    [
      'an unexpected error reply',
      `Command queue state error. If you can reproduce this, please report it. Last error: ERR ${SECRET}`,
      QUEUE_STATE,
      'ERR'
    ],
    [
      'an unexpected reply that is data',
      `Command queue state error. If you can reproduce this, please report it. Last reply: DUMMYPAYLOAD7`,
      QUEUE_STATE,
      undefined
    ],
    [
      'an unexpected data reply that quotes the other marker',
      'Command queue state error. If you can reproduce this, please report it. Last reply: x Last error: DUMMYPAYLOAD7',
      QUEUE_STATE,
      undefined
    ],
    [
      'a job scheduler iteration',
      `Failed to add repeatable job for next iteration: OOM ${SECRET}`,
      NEXT_ITERATION,
      'OOM'
    ],
    [
      'one sentinel that could not be reached',
      `failed to connect to sentinel 127.0.0.1:26379 because WRONGPASS ${SECRET}`,
      SENTINEL_CONNECT,
      'WRONGPASS'
    ],
    [
      'a cluster redirection limit',
      `Too many Cluster redirections. Last error: ReplyError: ERR ${SECRET}`,
      REDIRECTIONS,
      undefined
    ]
  ])('replaces the one of %s', (_label, text, message, code) => {
    const kept = redactRedisError(new Error(text)) as Error & { code?: string }

    expect(kept.name).toBe('RedisCommandError')
    expect(kept.message).toBe(message)
    expect(kept.code).toBe(code)
    expect(visible(kept)).not.toContain(SECRET)
    expect(visible(kept)).not.toContain('DUMMYPAYLOAD7')
  })

  it('replaces an error that has one in its cause', () => {
    const inner = new Error(`Failed to add repeatable job for next iteration: ERR ${SECRET}`)
    const kept = redactRedisError(new Error('outer', { cause: inner })) as Error

    expect(kept.message).toBe(REDIS_FAILURE_MESSAGE)
    expect(visible(kept)).not.toContain(SECRET)
  })

  it('replaces a cluster failure that holds a reply as its last node error', () => {
    const failed = Object.assign(new Error('Failed to refresh slots cache.'), {
      lastNodeError: reply(`ERR ${SECRET}`)
    })
    const kept = redactRedisError(failed) as Error

    expect(kept.message).toBe(REDIS_FAILURE_MESSAGE)
    expect(visible(kept)).not.toContain(SECRET)
  })

  it.each<[string, unknown]>([
    [
      'sentinels with no last error',
      new Error('All sentinels are unreachable and retry is disabled.')
    ],
    ['text that only quotes an opening', new Error('x: Command queue state error Last error: y')],
    [
      'a cluster failure with no reply',
      Object.assign(new Error('Failed'), { lastNodeError: new Error('Command timed out') })
    ],
    ['a message that is not text', { message: 1 }],
    [
      'a message that only answers as text would',
      {
        message: {
          startsWith: (): boolean => true,
          indexOf: (): number => 0,
          slice: (): string => 'ERR x'
        }
      }
    ]
  ])('returns %s as it is', (_label, value) => {
    expect(redactRedisError(value)).toBe(value)
  })

  it.each<[string, string, string]>([
    ['ioredis', 'built/connectors/SentinelConnector/index.js', 'All sentinels are unreachable'],
    ['ioredis', 'built/connectors/SentinelConnector/index.js', ' Last error: ${lastError.message}'],
    ['ioredis', 'built/DataHandler.js', 'Command queue state error'],
    ['ioredis', 'built/DataHandler.js', ' Last error: ${reply.message}'],
    ['ioredis', 'built/DataHandler.js', ' Last reply: ${reply.toString()}'],
    ['ioredis', 'built/connectors/SentinelConnector/index.js', '" because " +'],
    ['ioredis', 'built/cluster/index.js', '"Too many Cluster redirections. Last error: " + error'],
    ['bullmq', 'dist/cjs/classes/worker.js', 'Failed to add repeatable job for next iteration: '],
    ['bullmq', 'dist/esm/classes/worker.js', 'Failed to add repeatable job for next iteration: ']
  ])('still finds in the installed %s %s the text it matches: %s', (name, file, text) => {
    expect(installed(name, file)).toContain(text)
  })
})

/** Where each installed build is read, relative to its package. */
const BUILDS = [
  ['ioredis', 'built'],
  ['bullmq', 'dist/cjs'],
  ['bullmq', 'dist/esm']
] as const

/**
 * Text that puts an error's or a reply's text into another string: an interpolation of a value, of
 * the message of a call's result, or of a caller's detail, or a join.
 */
const EMBEDDING =
  /\$\{\s*[\w.]*(?:err|error|Error|reply|Message|detail)[\w.]*\s*\}|\$\{[^{}`]*\)\s*\.message\s*\}|["`']\s*\+\s*(?:err|error|lastError|reply)\b[\w.]*/g

describe('the pattern that finds an embedding', () => {
  it.each<[string, string]>([
    ['an identifier', 'new Error(`Failed: ${errorMessage}`)'],
    ['a property path', 'new Error(`Last error: ${lastError.message}`)'],
    ['a join', '"Last error: " + error'],
    // The form bullmq's worker uses for a legacy repeatable job, in its CommonJS build.
    [
      'a call result’s message',
      'new Error(`Failed: ${(0, job_scheduler_1.getLegacyRepeatableJobError)(job.repeatJobKey).message}`)'
    ],
    ['a call result’s message, as ES modules', 'new Error(`Failed: ${legacyError(key).message}`)'],
    // RelayError appends the text its caller hands it.
    ['a detail', 'super(`${MESSAGES[code]}${detail ? `: ${detail}` : ""}`)']
  ])('matches %s', (_form, source) => {
    expect(source.match(EMBEDDING)).not.toBeNull()
  })

  it('does not match an interpolation of an unrelated value', () => {
    expect('new Error(`Invalid queue: ${queueName}`)'.match(EMBEDDING)).toBeNull()
    expect('`${(0, keys_1.toKey)(name).length}`'.match(EMBEDDING)).toBeNull()
  })
})

/** Every `.js` file under `dir`, relative to `base`. */
function scripts(base: string, dir: string): string[] {
  return readdirSync(join(base, dir), { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.js'))
    .map((path) => join(dir, path))
}

/** Each place the installed builds embed an error's text, as `package file: text`, once each. */
function embeddings(): string[] {
  const found = BUILDS.flatMap(([name, dir]) => {
    const base = dirname(require.resolve(`${name}/package.json`))
    return scripts(base, dir).flatMap((file) =>
      [...readFileSync(join(base, file), 'utf8').matchAll(EMBEDDING)].map(
        ([text]) => `${name} ${relative('.', file)}: ${text.replace(/\s+/g, ' ')}`
      )
    )
  })
  return [...new Set(found)].sort()
}

/**
 * A message each site builds, or why it builds none that leaves as an error, or why the library never
 * reaches it. A site that only later BullMQ releases ship names the first of them in `since`.
 */
const SITES: Record<
  string,
  string | { readonly printed: string } | { readonly unreached: string; readonly since?: string }
> = {
  'ioredis built/DataHandler.js: ${reply.message}': `Command queue state error. Last error: ERR ${SECRET}`,
  'ioredis built/Redis.js: ${err.message}': { printed: 'a warning written to the console' },
  'ioredis built/cluster/index.js: " + error': `Too many Cluster redirections. Last error: Error: ${SECRET}`,
  'ioredis built/connectors/SentinelConnector/index.js: ${lastError.message}': `All sentinels are unreachable. Last error: ${SECRET}`,
  'ioredis built/connectors/SentinelConnector/index.js: " + err.message': `failed to connect to sentinel h:1 because ${SECRET}`,
  'ioredis built/index.js: " + err': { printed: 'a callback that writes to the console' },
  'ioredis built/index.js: " + reply': { printed: 'a callback that writes to the console' },
  'bullmq dist/cjs/classes/worker.js: ${errorMessage}': `Failed to add repeatable job for next iteration: ${SECRET}`,
  'bullmq dist/esm/classes/worker.js: ${errorMessage}': `Failed to add repeatable job for next iteration: ${SECRET}`,
  'bullmq dist/cjs/classes/worker.js: ${(0, job_scheduler_1.getLegacyRepeatableJobError)(job.repeatJobKey).message}': `Failed to add repeatable job for next iteration: Legacy repeatable job metadata is not supported (key: "${SECRET}")`,
  'bullmq dist/esm/classes/worker.js: ${getLegacyRepeatableJobError(job.repeatJobKey).message}': `Failed to add repeatable job for next iteration: Legacy repeatable job metadata is not supported (key: "${SECRET}")`,
  'bullmq dist/cjs/classes/relay-errors.js: ${detail}': {
    unreached: 'the relay, which the library never constructs',
    since: '6.4.0'
  },
  'bullmq dist/esm/classes/relay-errors.js: ${detail}': {
    unreached: 'the relay, which the library never constructs',
    since: '6.4.0'
  }
}

/** Whether the installed BullMQ is `since` or a later release. */
function reaches(since: string): boolean {
  const { version } = JSON.parse(installed('bullmq', 'package.json')) as { version: string }
  return version.localeCompare(since, undefined, { numeric: true }) >= 0
}

/** The sites the installed BullMQ and ioredis ship: those of every release, and those it has reached. */
function shipped(): string[] {
  return Object.entries(SITES)
    .filter(([, site]) => typeof site === 'string' || !('since' in site) || reaches(site.since))
    .map(([name]) => name)
    .sort()
}

describe('the errors the installed ioredis and BullMQ build out of another error’s text', () => {
  it('are each listed, and nothing listed is gone', () => {
    expect(embeddings()).toEqual(shipped())
  })

  it.each(
    Object.entries(SITES).filter((site): site is [string, string] => typeof site[1] === 'string')
  )('replaces the one of %s', (_site, text) => {
    const kept = redactRedisError(new Error(text)) as Error

    expect(kept.name).toBe('RedisCommandError')
    expect(kept.message).not.toBe(REDIS_FAILURE_MESSAGE)
    expect(visible(kept)).not.toContain(SECRET)
  })
})
