/**
 * @fileoverview Consolidated default values applied to module options.
 * @layer server/constants
 */

import type { JobsOptions } from 'bullmq'

/** Default worker concurrency — a non-serial starting point, tuned per workload. */
export const DEFAULT_WORKER_CONCURRENCY = 2 as const

/**
 * Maximum allowed concurrency per Worker. Values above this ceiling exhaust the
 * event loop, heap, and lock-renewal timers before providing meaningful throughput
 * gains. Single-digit hundreds are typical for I/O-bound workloads (BullMQ docs).
 */
export const MAX_WORKER_CONCURRENCY = 1_000 as const

/** Seconds in a day, for the retention ages below. */
const DAY_SECONDS = 24 * 3600

/** Seconds in a week. */
const WEEK_SECONDS = 7 * DAY_SECONDS

/**
 * Default options applied to every job enqueued through the service. The
 * `removeOnFail.count` cap bounds Redis memory growth under failure storms. The backoff jitter
 * spreads each retry over the upper half of its delay, so jobs that failed together (a Redis
 * outage, a downstream timeout) do not all retry in the same instant.
 */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 2000, jitter: 0.5 },
  removeOnComplete: { age: DAY_SECONDS, count: 1000 },
  removeOnFail: { age: WEEK_SECONDS, count: 5000 }
} as const satisfies JobsOptions

/** Default Mode B timeout (ms) to wait for Redis `ready` before throwing. */
export const DEFAULT_CONNECTION_READY_TIMEOUT_MS = 10_000 as const

/**
 * Default deadline (ms) for one Redis command on a connection the library opened. Well below the
 * ~73 s ioredis spends retrying a command before it gives up, so a frozen Redis fails a producer
 * call in seconds rather than holding the request for over a minute.
 */
export const DEFAULT_COMMAND_TIMEOUT_MS = 5_000 as const

/**
 * Teardown timer (ms) ioredis arms when `disconnect()` closes a client. Only the stream's `close`
 * event clears it, and a client whose stream has already closed (reconnecting, or ended) never
 * emits another, so the default of 2 000 ms holds the process that long after shutdown. At 1 ms a
 * forced `disconnect()` destroys a socket that is still open almost at once instead (measured on
 * ioredis 6.0.0: the process exits 2 ms after the call, against 2 002 ms with the default).
 */
export const DISCONNECT_TIMEOUT_MS = 1 as const

/**
 * Default deadline (ms) for one `enqueue` or `enqueueBulk` call, whatever the connection mode. It
 * covers a shared client whose retries are unbounded, which the command timeout cannot reach.
 */
export const DEFAULT_ENQUEUE_TIMEOUT_MS = 10_000 as const

/** Largest number of jobs one `getJobs` call may read. */
export const MAX_JOBS_PAGE_SIZE = 1_000 as const

/** Largest `limit` one `bulkFailed` call may ask for. */
export const MAX_BULK_FAILED_LIMIT = 10_000 as const

/** Default TTL (ms) for the metrics cache. */
export const DEFAULT_METRICS_CACHE_TTL_MS = 5_000 as const

/**
 * Default bound (ms) of `MetricsService.getAllWithinBound`, well under the 5000 ms a metrics
 * endpoint commonly gives a whole scrape.
 *
 * @example
 * const bound = options.metrics?.collectTimeoutMs ?? DEFAULT_METRICS_COLLECT_TIMEOUT_MS
 */
export const DEFAULT_METRICS_COLLECT_TIMEOUT_MS = 1_000 as const

/** Default window (ms) for in-flight jobs to drain before the worker is stopped on shutdown. */
export const DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS = 30_000 as const

/** Maximum number of jobs (or flow trees) accepted by one bulk call. */
export const MAX_BULK_SIZE = 1_000 as const

/**
 * The highest job priority BullMQ accepts: its `PRIORITY_LIMIT` is `2 ** 21 - 1` and `Job` refuses a
 * priority above it. A spec compares this with the installed BullMQ, so a change there fails CI.
 */
export const MAX_JOB_PRIORITY = 2_097_151 as const

/**
 * The most flow trees `FlowService.addBulk` has in flight at once. It adds one tree per BullMQ call so
 * a tree that fails is reported, and measured on 1 000 two-job trees 50 in flight takes as long as the
 * single bulk call (72 ms against 70 ms), where one at a time takes 493 ms.
 */
export const MAX_FLOW_TREES_IN_FLIGHT = 50 as const
