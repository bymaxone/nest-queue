/**
 * @fileoverview Unit tests for the library's default job options.
 * @layer server/constants
 */

import { Backoffs } from 'bullmq'
import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_CONNECTION_READY_TIMEOUT_MS,
  DEFAULT_ENQUEUE_TIMEOUT_MS,
  DEFAULT_JOB_OPTIONS,
  DEFAULT_METRICS_CACHE_TTL_MS,
  DEFAULT_METRICS_COLLECT_TIMEOUT_MS,
  DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS,
  DEFAULT_WORKER_CONCURRENCY,
  DISCONNECT_TIMEOUT_MS,
  MAX_BULK_SIZE,
  MAX_FLOW_TREES_IN_FLIGHT,
  MAX_JOBS_PAGE_SIZE,
  MAX_JOB_PRIORITY,
  MAX_WORKER_CONCURRENCY
} from './default-options'

describe('DEFAULT_JOB_OPTIONS backoff', () => {
  // Retries that all share one delay arrive in lock-step waves after an outage; the default
  // strategy must spread them.
  it('spreads the delay of a retry across half of the computed value', async () => {
    const { delay, jitter } = DEFAULT_JOB_OPTIONS.backoff
    const strategy = Backoffs.builtinStrategies.exponential?.(delay, jitter)
    if (strategy === undefined) throw new Error('no exponential strategy')

    const samples = await Promise.all(Array.from({ length: 400 }, async () => strategy(1)))

    expect(Math.min(...samples)).toBeGreaterThanOrEqual(delay / 2)
    expect(Math.max(...samples)).toBeLessThanOrEqual(delay)
    expect(Math.max(...samples) - Math.min(...samples)).toBeGreaterThan(delay / 4)
  })

  it('still grows exponentially with the attempt number', async () => {
    const { delay, jitter } = DEFAULT_JOB_OPTIONS.backoff
    const strategy = Backoffs.builtinStrategies.exponential?.(delay, jitter)
    if (strategy === undefined) throw new Error('no exponential strategy')

    const third = await strategy(3)
    expect(third).toBeGreaterThanOrEqual((delay * 4) / 2)
    expect(third).toBeLessThanOrEqual(delay * 4)
  })
})

describe('the defaults and ceilings, as literal copies', () => {
  it('holds the default job options whole', () => {
    expect(DEFAULT_JOB_OPTIONS).toStrictEqual({
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000, jitter: 0.5 },
      removeOnComplete: { age: 86_400, count: 1000 },
      removeOnFail: { age: 604_800, count: 5000 }
    })
  })

  it('holds each default and ceiling at the value the README documents', () => {
    expect({
      DEFAULT_WORKER_CONCURRENCY,
      MAX_WORKER_CONCURRENCY,
      DEFAULT_CONNECTION_READY_TIMEOUT_MS,
      DEFAULT_COMMAND_TIMEOUT_MS,
      DISCONNECT_TIMEOUT_MS,
      DEFAULT_ENQUEUE_TIMEOUT_MS,
      MAX_JOBS_PAGE_SIZE,
      DEFAULT_METRICS_CACHE_TTL_MS,
      DEFAULT_METRICS_COLLECT_TIMEOUT_MS,
      DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS,
      MAX_BULK_SIZE,
      MAX_JOB_PRIORITY,
      MAX_FLOW_TREES_IN_FLIGHT
    }).toStrictEqual({
      DEFAULT_WORKER_CONCURRENCY: 2,
      MAX_WORKER_CONCURRENCY: 1000,
      DEFAULT_CONNECTION_READY_TIMEOUT_MS: 10_000,
      DEFAULT_COMMAND_TIMEOUT_MS: 5000,
      DISCONNECT_TIMEOUT_MS: 1,
      DEFAULT_ENQUEUE_TIMEOUT_MS: 10_000,
      MAX_JOBS_PAGE_SIZE: 1000,
      DEFAULT_METRICS_CACHE_TTL_MS: 5000,
      DEFAULT_METRICS_COLLECT_TIMEOUT_MS: 1000,
      DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS: 30_000,
      MAX_BULK_SIZE: 1000,
      MAX_JOB_PRIORITY: 2_097_151,
      MAX_FLOW_TREES_IN_FLIGHT: 50
    })
  })
})
