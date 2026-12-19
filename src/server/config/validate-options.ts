/**
 * @fileoverview Fail-fast validation of user-supplied module options.
 * @layer server/config
 */

import { HttpStatus } from '@nestjs/common'
import type { BymaxQueueModuleOptions } from '../interfaces/queue-module-options.interface'
import { QueueException } from '../errors/queue-exception'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'
import { snapshotOptions } from './snapshot-options'
import { jobOptionsProblem, kindOf } from '../utils/job-defaults-problem'
import { isTimerDelayMs, MAX_TIMER_DELAY_MS } from '../utils/timer-delay'
import { assertWellFormed } from '../utils/assert-well-formed'
import { assertKeyMaterialWellFormed } from '../utils/key-material-options'

/** Throw a well-formed INVALID_OPTIONS exception carrying the failing reason. */
function invalid(reason: string): never {
  throw new QueueException(QUEUE_ERROR_CODES.INVALID_OPTIONS, HttpStatus.INTERNAL_SERVER_ERROR, {
    reason
  })
}

/**
 * Refuse a timer-valued option Node would not honour: `NaN` or above 2^31 - 1 ms a timer fires
 * after 1 ms, so a deadline would end at once, and a fraction is not a delay anyone meant.
 */
function checkTimerDelay(name: string, value: number | undefined): void {
  if (value !== undefined && !isTimerDelayMs(value)) {
    invalid(`${name} must be a whole number from 1 to ${String(MAX_TIMER_DELAY_MS)}`)
  }
}

/**
 * Refuse a bound of the depth read that a timer would not honour, and a cache TTL that is not a
 * whole number of milliseconds `>= 0`. `NaN` is neither below 0 nor above anything, so a range
 * check alone would let it through as a TTL and silently turn the cache off; a fraction or an
 * infinite TTL is not a duration anyone meant.
 */
function checkMetrics(metrics: BymaxQueueModuleOptions['metrics']): void {
  checkTimerDelay('metrics.collectTimeoutMs', metrics?.collectTimeoutMs)
  const cacheTtlMs = metrics?.cacheTtlMs
  if (cacheTtlMs !== undefined && !Number.isInteger(cacheTtlMs)) {
    invalid('metrics.cacheTtlMs must be a whole number')
  }
  if ((cacheTtlMs ?? 0) < 0) {
    invalid('metrics.cacheTtlMs must be >= 0')
  }
}

/**
 * Refuse a switch that is not a boolean. A string such as `'false'`, which is what an environment
 * variable holds, is truthy, so `drainOnShutdown: process.env.X` would delete every waiting job at
 * shutdown; `null` is the same mistake as an unset variable. Only the type is named, never the value.
 */
export function checkFlag(path: string, value: unknown): void {
  if (value !== undefined && typeof value !== 'boolean') {
    invalid(`${path} must be a boolean, received ${kindOf(value)}`)
  }
}

/** Refuse each of the switches that is not a boolean. */
function checkFlags(opts: BymaxQueueModuleOptions): void {
  checkFlag('isGlobal', opts.isGlobal)
  checkFlag('flows.enabled', opts.flows?.enabled)
  checkFlag('metrics.enabled', opts.metrics?.enabled)
  checkFlag('shutdown.drainOnShutdown', opts.shutdown?.drainOnShutdown)
}

/** Refuse a drain timeout that is not positive or does not fit a timer; an absent one is accepted. */
function checkDrainTimeout(drainTimeoutMs: number | undefined): void {
  // `Number` reads an absent value as NaN, which is not `<= 0`, so an absent timeout is accepted.
  if (Number(drainTimeoutMs) <= 0) {
    invalid('shutdown.drainTimeoutMs must be > 0')
  }
  checkTimerDelay('shutdown.drainTimeoutMs', drainTimeoutMs)
}

/** Refuse default job options BullMQ would drop or fail on, and ids that are not well-formed UTF-16. */
function checkJobDefaults(defaults: BymaxQueueModuleOptions['defaultJobOptions']): void {
  const problem = jobOptionsProblem(defaults, 'defaultJobOptions')
  if (problem !== undefined) invalid(problem)
  assertKeyMaterialWellFormed(defaults, 'defaultJobOptions')
}

/**
 * Whether ioredis can parse `url`. It reads a `redis://` or `rediss://` URL as it is and prefixes
 * every other string with a scheme (`redis:` for `//host`, `redis://` otherwise) before handing it
 * to the WHATWG parser, which rejects what it cannot read and makes the client constructor throw
 * `Invalid URL`. It then percent-decodes the user name and the password, which throws on a
 * malformed escape such as a literal `%` the parser itself accepts. A unix socket path never
 * reaches the parser there, and with the prefix it always parses here, so it needs no case of its
 * own.
 */
function isParseableUrl(url: string): boolean {
  const candidate = /^rediss?:\/\//i.test(url)
    ? url
    : url.startsWith('//')
      ? `redis:${url}`
      : `redis://${url}`
  if (!URL.canParse(candidate)) return false
  const { username, password } = new URL(candidate)
  let decodable = true
  try {
    decodeURIComponent(username)
    decodeURIComponent(password)
  } catch {
    decodable = false
  }
  return decodable
}

/**
 * Refuse a host's own ioredis timer that Node would not honour. ioredis arms a timer with each, so
 * a value above 2^31 - 1 ms or `NaN` ends the connect or every command after one millisecond. A
 * `connectTimeout` of 0 is left alone, since ioredis arms no connect timer for it; a `commandTimeout`
 * of 0 is refused, since ioredis arms a timer that fires at once.
 */
function checkConnectionTimers(connection: object): void {
  const options = (connection as { options?: Record<string, number> | null }).options
  checkTimerDelay('connection.options.commandTimeout', options?.commandTimeout)
  const connect = options?.connectTimeout
  checkTimerDelay('connection.options.connectTimeout', connect === 0 ? undefined : connect)
}

/** The timer options checked as delays, in the order they are checked. */
export const TIMER_DELAY_KEYS = [
  'commandTimeoutMs',
  'enqueueTimeoutMs',
  'connectionReadyTimeoutMs'
] as const

/**
 * Validate user-provided options at module bootstrap. Fails fast with an
 * actionable reason and never silently corrects a value.
 *
 * @param opts - The raw module options passed to `forRoot`.
 * @throws QueueException with code `INVALID_OPTIONS` on any violation.
 */
export function validateOptions(given: BymaxQueueModuleOptions): void {
  const opts = snapshotOptions(given)
  const cfg = (opts as { connection?: object | string }).connection
  // The snapshot drops a `null` connection as not given, so only `undefined` or a non-object remains to refuse.
  if (typeof cfg !== 'object') {
    invalid('connection is required')
  }

  assertWellFormed(opts.prefix, 'prefix')

  const hasClient = 'client' in cfg
  const hasUrl = 'url' in cfg
  const hasOptions = 'options' in cfg

  if (!hasClient && !hasUrl && !hasOptions) {
    invalid('connection must specify client | url | options')
  }
  if (hasClient && (hasUrl || hasOptions)) {
    invalid('connection.client is mutually exclusive with url/options')
  }

  // ioredis reads an unusable url (absent, empty, `null`, an object) as "no url" and connects to
  // localhost:6379, and a number as a port, so the mistake would surface as a connection to the
  // wrong server rather than as an error.
  if (hasUrl) {
    const url: unknown = cfg.url
    if (typeof url !== 'string' || url.trim() === '') {
      invalid('connection.url must be a non-empty string')
    }
    if (!isParseableUrl(url)) {
      invalid('connection.url is not a valid Redis URL')
    }
  }

  checkConnectionTimers(cfg)

  checkFlags(opts)

  checkDrainTimeout(opts.shutdown?.drainTimeoutMs)

  checkMetrics(opts.metrics)

  checkJobDefaults(opts.defaultJobOptions)

  for (const key of TIMER_DELAY_KEYS) {
    checkTimerDelay(key, opts[key])
  }
}
