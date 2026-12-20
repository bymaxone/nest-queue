# Changelog

All notable changes to `@bymax-one/nest-queue` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

Versioning is **not** strict [SemVer](https://semver.org/spec/v2.0.0.html) while this API is
pre-stable: breaking changes ship in minor and patch releases by explicit `@bymax-one` policy, so a
version number carries no compatibility information. The **Apply to a derived backend** note, on the
entries that carry one, is the compatibility contract — read it, not the number.

---

## [Unreleased]

The package now describes itself to `@bymax-one/nest-core`'s capability contract, without importing the core.

### Added

- `BYMAX_QUEUE_CAPABILITIES`, the frozen list of capability names the package reports (`queue`, `queue.flows`, `queue.metrics`, `queue.telemetry`, `queue.admin`, `queue.observability`), and its member union `BymaxQueueCapabilityName`. `BymaxQueueModule` registers one contributor that reports each name as enabled or not, none of them public, carrying names and flags only. It applies the core's metadata key and contribution shape itself, so the root and admin bundles hold no reference to `@bymax-one/nest-core`; a spec compares the declarations with the real core. `BymaxQueueAdminModule` and `BymaxQueueObservabilityModule` each provide a marker the contributor looks up, which is how `queue.admin` and `queue.observability` come on.

### Apply to a derived backend

- Nothing is required. An application whose core has capabilities enabled sees six new hidden entries under the first segment `queue`; no other contributor may use that segment. The peer range of `@bymax-one/nest-core` is unchanged.

## [1.6.0] — 2026-12-16

A new subpath, `@bymax-one/nest-queue/admin`, reads the declared queues for an operator console: counts, jobs, one job and the schedulers. It only reads. Against 1.5.1 the main entry gains reads and writes on `QueueService`, error codes and log events, and some inputs that were accepted before are now refused (see _Changed_).

### Added

- `@bymax-one/nest-queue/admin` with `BymaxQueueAdminModule.forRoot` / `forRootAsync` and `QueueInspectionService` (`listQueues`, `getQueue`, `listJobs`, `getJob`, `listSchedulers`, `describeConfig`). The queues it may read are the ones the host declares; any other name is refused with `queue.queue_not_found` before a queue is opened. A job's data, return value and logs are never returned: `getJob` describes the payload by its size and its top-level key names. Pages are cursor based, bounded, and the cursor is tied to its queue, list and order. No guard, route or authentication is shipped: the service is for an operator, not for a tenant.
- `QueueService.isPaused(queueName)` and `QueueService.getJobCounts(queueName)`, which count every state including `prioritized` and `waiting-children`, under the same per-call deadline and error mapping as every other read.
- `QueueService.getDelayedRunAt(queueName, jobIds)` and the optional `delayUntil` (ISO 8601) on a delayed job's summary and detail. BullMQ keeps no run-at time on the job; it is the high bits of the job's score in the delayed set, which the new read converts to epoch milliseconds, and an end-to-end test on a real Redis pins it for a delayed add, a retry with backoff and `changeDelay`.
- Error codes `queue.invalid_query` and `queue.limit_exceeded`, both HTTP 400, raised by the new reads for a malformed parameter or cursor and for a page larger than `maxPageSize`.
- `QueueActionsService` (`pauseQueue`, `resumeQueue`, `retryJob`, `removeJob`) on queues declared with `isActionable: true`, each taking a trailing `{ actor }`. `QueueService` gains `retryJob` and `removeJob`. Error codes `queue.invalid_job_state` and `queue.queue_not_actionable` (409) and `queue.audit_actor_required` (400).
- Bulk actions on the failed set: `QueueActionsService.requeueFailed` and `discardFailed` move or remove the oldest failed jobs, at most `limit` per call (default and ceiling `maxBulkSize`; a larger `limit` is `queue.limit_exceeded`, never clamped). A `requeueFailed` `olderThan` is an ISO 8601 date, or a date and time ending in `Z` or a `±hh:mm` offset; `discardFailed` takes `olderThanMs`. `isDryRun` counts and writes nothing. A call stopped by its deadline after its first write returns what was done with `isComplete: false`, a `remainingCount` and `isOutcomeKnown`, which is `false` while a later write may still have applied. The deadline is clamped to 2^31 - 1 ms, the longest delay Node honours, so a large `timeoutMs` can no longer end a bulk call after one millisecond.
- A host audit sink, `IQueueAdminAuditSink` (`record(event)`), passed as `audit` to `BymaxQueueAdminModule.forRoot`. After every action that carries an actor, completed or failed, the library calls it once and waits for it for what is left of the call's deadline, never less than 100 ms. A sink that throws, rejects or does not answer loses that one record and logs `QUEUE_AUDIT_RECORD_LOST` (`action`, `state`); it never changes what the action returned. Without a sink every action is refused with `queue.admin_actions_disabled` (503) before anything is opened. At boot, an administration `timeoutMs` below the module's `enqueueTimeoutMs` is refused with `queue.admin_timeout_too_short`.
- Log event `QUEUE_ADMIN_ACTOR_REFUSED` (warn), written when an action is called with no usable actor and refused, as `queue.audit_actor_required` or, when the queue check fails first, as `queue.queue_not_found` or `queue.queue_not_actionable`, with `action`, `queue` (when declared) and `code` and no actor data. A call with no usable actor has no event to record, so this log line is its only trace.

### Changed

- A host's own `connection.options.connectTimeout` or `commandTimeout` that Node would not honour is refused at boot with `queue.invalid_options`, naming the field: `NaN`, a negative or non-integer number, `Infinity`, or a value above 2^31 - 1. `connectTimeout: 0` is still accepted, since ioredis arms no connect timer for it. `commandTimeout: 0` is refused: ioredis arms a timer that fires at once, so every command failed after one millisecond. This is an added refusal of values that never worked as intended.
- **Breaking:** a `Date` as a job scheduler's `endDate` is now refused with `INVALID_REPEAT_OPTIONS`; pass `date.toISOString()` or epoch milliseconds. A text `endDate` that has a time but no offset, or is in a lenient form such as `Jan 1 2099`, is refused too, because it was read in the server's time zone. Both were accepted before and BullMQ ran the scheduler up to that moment. A number of epoch milliseconds and an ISO 8601 string ending in `Z` or a `±hh:mm` offset are accepted as before.

### Fixed

- `QueueService.getJob`, `getJobs`, `getJobSchedulers` and `getMetrics` no longer cache a queue they open. A read on a queue name the process did not hold built a `Queue` with the module defaults and kept it, so a later `getOrCreateQueue(name, overrides)` was handed that queue and its overrides were dropped without a warning. A read on a name the process does not hold now uses a queue opened for that one read and closed after it, on the shared connection; a name it does hold is read through the held queue as before. The same applies to the new `isPaused` and `getJobCounts`.

### Documentation

- The README gains the `/admin` section: what it reads, every option and its default, the bounds, the error codes and the security model.

### Apply to a derived backend

- To use the console reads, import `BymaxQueueAdminModule` from `@bymax-one/nest-queue/admin` alongside `BymaxQueueModule`, declare the queues, and put your own authentication in front of any route that calls the service; the module ships none. Do not expose it to a tenant administrator: job ids, key names and failure text cross tenants.
- A `switch` over `QueueErrorCode` that is exhaustive must now also handle `queue.invalid_query`, `queue.limit_exceeded`, `queue.invalid_job_state`, `queue.queue_not_actionable`, `queue.audit_actor_required`, `queue.admin_actions_disabled` and `queue.admin_timeout_too_short`.
- A scheduler that passes a `Date` as `endDate`, or a text `endDate` with a time but no offset, must now pass `date.toISOString()`, epoch milliseconds, or a string ending in `Z` or a `±hh:mm` offset. A connection that sets `commandTimeout: 0` must drop it or give a real delay, or boot is refused.
- Administration actions need an audit sink: pass `audit` to `BymaxQueueAdminModule.forRoot`, or every action is refused with `queue.admin_actions_disabled`.

## [1.5.1] — 2026-12-16

Against 1.5.0 the public surface is unchanged. `getOrCreateQueue` now ignores `connection` and `prefix` in its overrides, and ill-formed key-material options are refused in more places.

### Fixed

- **Behavior change:** `getOrCreateQueue` now ignores a `connection` or `prefix` in its overrides. The type omits both, but a JavaScript caller or a cast could send them, and the queue then sat on a keyspace or connection no worker of the module reads, with nothing thrown. A caller that passed either on purpose now gets the module's own.
- A lone surrogate is refused in `options.repeatJobKey` and in the `key` and `jobId` of a schedule passed to `upsertJobScheduler`. BullMQ writes a lone surrogate as U+FFFD, so two strings differing only there would name one key; `repeatJobKey` is read as a key part by BullMQ's removal scripts, while `key` and `jobId` are not keys on the BullMQ version tested and are refused so they cannot become one.
- The same refusal applies to `repeatJobKey` in the module's `defaultJobOptions`, which BullMQ merges into every job. Job options and default job options share one list of key-material paths, so a path cannot be covered in one place and missed in the other.

### Documentation

- The JSDoc of `getOrCreateQueue` and `FlowService.getProducer` now says the raw BullMQ handle skips the checks of this service.

### Apply to a derived backend

- If you pass `connection` or `prefix` in the overrides of `getOrCreateQueue` (only possible past the type), stop: the queue now takes the module's own, which is where your workers read. Build the queue with BullMQ directly if you meant a different connection or keyspace.
- A `repeatJobKey` in `defaultJobOptions` or in a job's options, or a `key` or `jobId` of a schedule, that holds an unpaired surrogate now fails with `INVALID_OPTIONS`. Run `String.prototype.toWellFormed()` on such a value first if you want it replaced by U+FFFD rather than refused.

## [1.5.0] — 2026-12-15

The package moves to the current major of its stack: Node.js 26, NestJS 12 and an ESM-only build.

### Changed

- **Breaking:** `engines.node` is `>=26.0.0`, up from `>=24.0.0`.
- **Breaking:** `@nestjs/common` and `@nestjs/core` peers are `^12.6.0`. NestJS 11 is no longer supported.
- **Breaking:** the package is ESM-only. The `.cjs` bundles and `.d.cts` declarations are gone, and the `exports` map of each subpath declares `types` and `default`. `require()` still loads every subpath, through the same ESM file.
- **Breaking:** the optional peer `@opentelemetry/api` is `^1.10.0`, up from `^1.9.0`.
- **Breaking:** the optional peer `prom-client` is replaced by `@prometheus-io/client ^0.16.1`, the name the Prometheus project publishes its Node.js client under.
- **Breaking:** the optional peer `@bymax-one/nest-core` is `^1.8.0`, up from `^1.6.10`. 1.8.0 serves a `@prometheus-io/client` registry.
- `QueueException` removes the own `cause` property that the `HttpException` of NestJS 12 declares on every instance, so the cause of a failed read of your options, which the library defines as non-enumerable, stays non-enumerable. A cause the library assigns is enumerable.

### Apply to a derived backend

- Run on Node.js 26 or later and upgrade the application to NestJS 12 together with this package.
- A Jest suite that loads NestJS 12 runs with `node --experimental-vm-modules node_modules/jest/bin/jest.js`.
- Replace any deep path to `dist/**/index.cjs` or `index.d.cts` with the package subpath.
- If you import `@bymax-one/nest-queue/observability`: remove `prom-client`, install `@prometheus-io/client` and `@bymax-one/nest-core` 1.8.0 or later, and change your own `prom-client` imports to `@prometheus-io/client`. Metrics registered on a `prom-client` registry are not served by the one `@bymax-one/nest-core` owns.

## [1.4.0] — 2026-12-15

Against 1.3.4 the public surface is unchanged. Ids and job names that feed a Redis key or pick a handler are validated more strictly.

### Security

- A queue name, job id, parent id, scheduler id, deduplication id or key prefix holding an unpaired UTF-16 surrogate is refused before BullMQ is asked anything. BullMQ encodes a Redis key as UTF-8, which writes every lone surrogate as U+FFFD, so two strings that differ only in a lone surrogate, or in a lone surrogate and a real U+FFFD, named the same key: the same job, the same scheduler record, the same deduplication window or the same queue. This is hardening, not a reported vulnerability.

### Changed

- A string holding a lone surrogate is now refused with `INVALID_OPTIONS` (400), naming the field and never echoing the value. A well-formed U+FFFD and a correctly paired surrogate (an emoji) are still accepted.
- A job name holding a lone surrogate is refused wherever a job name is accepted, since a name round-trips through Redis as U+FFFD and picks the handler.
- A scheduler `template.opts` runs the same checks as a job's options, before the queue is built. A template carrying a reserved `jobId` or an invalid option value is now refused, as it is for a job; it was passed through before.

### Apply to a derived backend

- Ids that come from your own data and could carry unpaired surrogates (text cut at a code unit, or decoded from a lossy source) now fail with `INVALID_OPTIONS` where they were accepted before. Run `String.prototype.toWellFormed()` on such an id first if you want it replaced by U+FFFD rather than refused.

## [1.3.4] — 2026-12-08

The `ioredis` peer floor rises to 6.1.1. Against 1.3.3 the published package differs in `README.md`, `CHANGELOG.md` and `package.json`.

### Fixed

- The peer range no longer admits an `ioredis` release on which a worker can stop for good. With `ioredis` 6.0.0 and `bullmq` 6.0.7 to 6.3.2, after an outage in which Redis refused connections (measured at 9 seconds), the worker processed no job again while still reporting that it was running, and `Worker.close()` did not return. Every pair of `bullmq` 6.0.0 to 6.7.13 with `ioredis` 6.0.0, 6.1.0 and 6.1.1 was measured, and only those failed. The cause: `bullmq` 6.0.7 began to disconnect a blocking read that does not settle ([bullmq#4484](https://github.com/taskforcesh/bullmq/pull/4484)), `ioredis` 6.0.0 never ends a client disconnected while it is reconnecting (fixed in 6.1.0, [ioredis#2245](https://github.com/redis/ioredis/pull/2245)), and `bullmq` 6.3.3 stopped disconnecting one that is ([bullmq#4586](https://github.com/taskforcesh/bullmq/pull/4586)).

### Changed

- `peerDependencies.ioredis` is `^6.1.1`, up from `^6.0.0`. `bullmq` stays `^6.0.0`. 6.1.0 already has the fix; the floor is 6.1.1 because the type declarations of 6.1.0 report `TS7016` with `skipLibCheck` off and `noImplicitAny` on, so the README note about it is gone.

### Apply to a derived backend

- Install `ioredis` 6.1.1 or later, and check what your lockfile resolves: a package manager that only warns about peer ranges keeps an older `ioredis`.

## [1.3.3] — 2026-12-07

Two start-up fixes, documentation and test pins. Against 1.3.2 the published package differs in `dist/`, `README.md`, `CHANGELOG.md` and `package.json`; the declared types do not change, and neither do the peer ranges.

### Fixed

- `forRootAsync` (`useFactory`, `useClass` and `useExisting`) boots in a code-first GraphQL application. Since 1.2.27 the options object it provides had no `constructor`, which `@nestjs/graphql` reads on every provider, so the application stopped at start with a `TypeError` that carried no message. `forRoot` was not affected. The object still inherits nothing, and the new `constructor` is not enumerable, so `Object.keys` and spread leave it out.
- A `@Processor` class provider that is not a singleton (`Scope.REQUEST`, `Scope.TRANSIENT`, or request-scoped through a dependency) now stops the application at start with `queue.worker_registration_failed`, whose details name the class and its scope. Before, a worker was registered for it and its jobs ran on an object whose constructor had never run, so every injected dependency was `undefined`, with no warning.
- The README's `pnpm-workspace.yaml` entry for `ERR_PNPM_IGNORED_BUILDS` now uses `allowBuilds`. The
  `onlyBuiltDependencies` entry it showed does not approve the build on pnpm 11. The note on skipping the
  build now says to answer `false`, and that a prebuilt binary still loads without the build script.

### Changed

- The README note on `TS7016` for `redis-errors` now says that upgrading to `ioredis` 6.1.1 removes the error. A consumer of the package compiling with `skipLibCheck` off reported it on 6.1.0 and compiled on 6.1.1.
- The test suites run against `bullmq` 6.7.13 and `ioredis` 6.1.1, up from 6.7.10 and 6.1.0.
- The README shows the OpenSSF Best Practices badge.

### Apply to a derived backend

- A `@Processor` class provider that is not a singleton now stops the start, even one with no dependencies: remove its `scope`, and any request-scoped dependency.

---

## [1.3.2] — 2026-12-04

Documentation only. Against 1.3.1 the published package differs in `README.md`, `CHANGELOG.md` and `package.json`; `dist/` and the declared types do not change.

### Changed

- The production checklist item on idempotent handlers in the README now names a Redis at its `maxmemory` limit under `noeviction` as a case that replays a job, beside retries and stalled-job recovery.

---

## [1.3.1] — 2026-12-03

### Added

- `QUEUE_PROCESSOR_NOT_REGISTERED` (`warn`, field `queue`) is written once for a provider whose `constructor` names a `@Processor` class that is not in its prototype chain, such as a wrapper built with `Object.create`. Discovery skipped it without a word before; it still registers no worker.

### Changed

- The prototype guard also holds `Buffer`, its prototype and the globals that name them to what they were when the library loaded, so a replaced or removed member is a refusal. `Buffer.poolSize` is left out, since a host may set it on purpose. A test suite that spies on or patches `Buffer.from`, `Buffer.alloc` or a method of `Buffer.prototype` is refused until the spy is restored, as one on `JSON.stringify` is.
- The count of deferred jobs that `QUEUE_JOB_DEFERRED_GUARD_REFUSED` suppresses inside its one-minute window is written when the window ends, by one unref'd timer that is cleared when the worker closes. Before, it waited for the next deferral. A count still pending at close is not written.
- The README Quick Start is lint-clean as written: `enqueue` is called without an explicit `void` result type, and the example handler returns `Promise.resolve()` instead of being an `async` method with no `await`. No runtime code changes.
- Two sandboxed-worker known limits in the README are now pinned by an end-to-end spec against a real Redis: a job's code keeps running after the drain budget ends, and a processor still loading when it ends runs its job once loaded while the host stays alive. The end-to-end run no longer forces Jest to exit. No runtime code changes.

### Fixed

- `FlowService.addBulk` refuses a batch over 1000 trees by its count before it reads any of them. It copied and checked every tree first, so an oversized batch cost the work of validating all of it before the refusal. The refusal is the same `BULK_ENQUEUE_FAILED` with `batch size exceeds limit`.

### Known limits

- `assertFlowTree` finds a loop by walking each node's ancestors, so the check is O(nodes × depth) in the size of a flow. The flow is the caller's own, built in its own process, and a tree is not capped in depth.

## [1.3.0] — 2026-11-30

Against 1.2.37 the public surface gains an optional `QueueObserver` hook and the `QueueObserverRegistry` method that calls it, and the runtime of the main entry changes.

### Added

- `QueueObserver` has an optional `jobFailedWithoutRun` hook, and `QueueObserverRegistry` the method that calls it, for a job an in-process worker reports as failed without having run its processor: stalled past `maxStalledCount`, started past `maxStartedAttempts`, or a flow parent whose child failed with `failParentOnFailure`. An observer without the hook is unaffected.

### Fixed

- `bymax_queue_jobs_total` counts those jobs as `failed`. The duration histogram gets no sample for them.
- The call of an async observer hook, the join of `MetricsService.getAll`, the rejection of a job with no handler, and the call of an async `@OnWorkerEvent` or `@OnQueueEvent` handler built or joined promises through the global `Promise` binding, so a host that replaced it after load had them built by its replacement. They now use the intrinsic constructor and owned awaits, as the 1.2.27 entry said every promise the library builds already did.
- The error ioredis builds when a cluster command gives up after too many redirections was passed on with its message. It is now replaced like the other errors ioredis or BullMQ builds out of another error's message.

### Changed

- The library supplies its own key, `undefined` unless you set it, for the maintenance-notification options of ioredis, as it does for the other ioredis option names.
- Tested against bullmq 6.7.10, ioredis 6.1.0 and bullmq-otel 2.0.1, and against 6.0.0, 6.0.0 and 2.0.0. The peer ranges are unchanged.
- Troubleshooting documents the `TS7016` that the declarations of ioredis 6.1.0 raise with `skipLibCheck` off and `noImplicitAny` on.
- The README names the commitlint configuration file of the repository as `commitlint.config.mjs`.
- The README's code examples drop trailing commas, matching the formatting of the source.
- SECURITY.md names no version in its supported-versions table: the latest `1.x` minor receives security fixes.
- Loading the library throws a `TypeError` naming the key when `Function.prototype.toString`, `RegExp.prototype.test`, `Promise.prototype.then`, `Date.now` or `Object.prototype.isPrototypeOf` is not an own data property. Before, a missing `Function.prototype.toString` or `RegExp.prototype.test` already failed the load with a generic `TypeError`; a missing `Date.now` or `Object.prototype.isPrototypeOf` loaded and failed at the first call through it; a missing `Promise.prototype.then` loaded and silently skipped the rejection listener the wait attaches before refusing a promise whose `await` a host could steer.
- `MetricsService.getAll` still rejects at the first failed queue read, without waiting for a read that is still pending. When several reads have failed by the time it handles the first failure, it rejects with the failure of the first queue in cached order, where it rejected with the first to fail in time.
- The README and SECURITY.md say when the prototype guard sees a replaced built-in: at the next guarded operation after load, and not at all when it was replaced before the library was imported, except for the standard methods of `Object.prototype`.

### Apply to a derived backend

- `bymax_queue_jobs_total{outcome="failed"}` now also counts jobs failed without having run their processor: an alert or ratio against the duration histogram's count sees them.
- To hear of those jobs in your own observer, implement `jobFailedWithoutRun`.

---

## [1.2.37] — 2026-11-28

Against 1.2.36 the public surface is unchanged and the runtime of the main entry changes.

### Changed

- The `QUEUE_JOB_FAILED` warning carries the job's name and id without control characters or line breaks, and each cut to 128 characters and an ellipsis when longer.

### Fixed

- A depth read in flight when `MetricsService.invalidate` is called no longer caches what it reads.
- A worker's connection, and the blocking connection BullMQ duplicates from it, keep an error listener for their whole life, including after the worker closed.
- A shutdown during a Redis outage no longer leaves a worker's blocking connection reconnecting, which kept the process from exiting.
- A `QueueEvents` whose construction fails no longer leaves open a connection BullMQ had already duplicated for it.

### Apply to a derived backend

- If you match `QUEUE_JOB_FAILED` lines by job name or id, a value longer than 128 characters is now cut.
- On those lines, a job name or id that holds a control character or a line break is now altered.
- A job name and a custom `jobId` are written to that line: keep secrets and personal data out of both.
- A fault on a worker's connection also writes `QUEUE_CLIENT_ERROR`, with `role` `worker: <queue name>`.

---

## [1.2.36] — 2026-11-27

Against 1.2.35 the runtime of the main entry changes.

**Apply to a derived backend:** where code reads the message, the name, `command` or `previousErrors` of an error Redis replied with, read its `code` instead.

### Changed

- An error that is, or wraps, a Redis reply or an error carrying a command is passed on as an `Error` named `RedisCommandError` with a fixed message and a `code`, when one can be read. So is an error ioredis or BullMQ builds out of another error's message. This applies to the rejections of `QueueService`, `FlowService` and `WorkerRegistry.unregister`, the `cause` of the library's exceptions, `err` on its log lines and what a trace hook is shown. Other errors are passed on as before.

---

## [1.2.35] — 2026-11-27

Against 1.2.34 the main entry gains an option and a method, and the runtime of the main and observability entries changes.

### Added

- `metrics.collectTimeoutMs` (default `1000`) and `MetricsService.getAllWithinBound()`, which settles as `getAll()` does when that happens within the bound, and answers an empty list otherwise.
- A failed attempt of a job is logged as a `QUEUE_JOB_FAILED` warning with the queue, the job's name and id, the attempt and the class of the error. It carries no payload and no error message. Jobs the processor handed back write nothing.

### Fixed

- `bymax_queue_depth` waits for Redis for at most `metrics.collectTimeoutMs`. It waited for as long as the command did, so with Redis frozen a `/metrics` endpoint with the same deadline answered 503 and lost every series, not only the depth.

### Apply to a derived backend

- Every failed attempt now writes a `warn` line that names the job. If your job names or custom job ids can hold personal data or secrets, change them before upgrading.
- If a scrape needs more than 1000 ms to read the depth of all your queues, raise `metrics.collectTimeoutMs`.

---

## [1.2.34] — 2026-11-27

Documentation only. Against 1.2.33 the built `dist/` is unchanged.

### Changed

- The README names public members it had left out, among them `ConnectionResolver.ping` and `QueueHealthIndicator.check`.
- The README says which members the module itself calls, and that `awaitReady()` waits while the client is connecting or reconnecting.
- The 1.2.26 section is shorter where it repeated details that the README holds.

---

## [1.2.33] — 2026-11-26

Against 1.2.32 the signatures are unchanged; the runtime of the main entry changes.

### Fixed

- A `backoff` object whose `type` is neither `'fixed'` nor `'exponential'` is refused with `INVALID_OPTIONS`. BullMQ needs a `backoffStrategy` for any other type, which `WorkerRegistry` does not pass to its workers; without one the failed job could not be moved and stayed `active`.
- `jobFinished`, and with it `bymax_queue_jobs_total`, reports `retried` only when BullMQ moved the job to be run again. It read the job's options before, and said `retried` for a job BullMQ did not schedule: a backoff type with no strategy, or a backoff strategy or delay answering `-1`.

### Changed

- A failed attempt is reported once BullMQ has moved its job, not when the processor threw. A failure BullMQ does not try to move, such as one a shutdown stopped waiting for, is reported to no observer. The duration is still the time the processor ran.

#### Apply to a derived backend

- A custom `backoff` type is now refused by `enqueue`, `enqueueBulk`, `FlowService.add` and `FlowService.addBulk`, and in `defaultJobOptions`, where `forRoot` throws. This also reaches a host that only produced jobs for a BullMQ worker of its own with a `backoffStrategy`, and one that set `settings` on a registered worker: add those jobs through the BullMQ `Queue` or `FlowProducer`.
- A `backoff` object with no `type`, such as `{ delay: 1000 }`, is refused too, whatever the `attempts`. Say `{ type: 'fixed', delay: 1000 }` or the number `1000`.
- The options of an `upsertJobScheduler` template are not checked for this.
- Jobs added through `getCachedQueues()` or `FlowService.getProducer()` are not checked for `backoff`.
- A failure BullMQ never tries to move is not counted.
- A test that calls a registered processor itself hears no `failed` or `retried` unless it also calls the job's `moveToFailed`, as BullMQ does.

---

## [1.2.32] — 2026-11-26

Documentation only. Against 1.2.31 the built `dist/` is unchanged.

### Changed

- The README says what `bymax_queue_jobs_total` does and does not tell about dead-lettered jobs: its `failed` outcome does not say that a job was moved to a dead-letter queue, and a job BullMQ fails without running the processor (stalled past `maxStalledCount`, or a flow parent failed by its child) does not change the counter.

---

## [1.2.31] — 2026-11-26

Against 1.2.30 the declarations are unchanged; the runtime of the main entry changes.

### Added

- The log event `QUEUE_JOB_DEFERRED_GUARD_REFUSED` (warn), with `queue` and `deferred`. An in-process worker writes it when the prototype guard refuses before a job runs and the job goes back to the delayed set. Before, such a job was moved with nothing logged and no job metric. At most one line a minute for each worker: the first deferred job is logged at once, and the next line, written by the first job deferred a minute or more later, carries the number deferred since the previous one. No timer is armed, so the count of a last burst is not written.

### Changed

- The README states that `bymax_queue_jobs_total` has no `dead_lettered` outcome as a known limit.
- **The main entry bundle is larger.** The brotli budgets of `dist/server/index.mjs` and `dist/server/index.cjs` were raised to 22,734 B and 22,820 B.

---

## [1.2.30] — 2026-11-26

Against 1.2.29 the declarations gain one optional worker option; the runtime of the main entry changes.

### Added

- The worker option `maxStalledCount`, handed to the BullMQ `Worker` of both registration paths. A whole number, `0` or more; without it BullMQ's default of `1` applies.

### Fixed

- A provider value without a `@Processor` class's prototype in its chain is no longer registered as that processor because its `constructor` property names the class. Beside a real instance of the class, such a value failed the bootstrap with `DUPLICATE_PROCESSOR`.
- A sandboxed (file-based) job that is still running when the shutdown stops its worker has its outcome dropped, and the job is left to stall. Measured before the fix with `redis:7` and BullMQ 6.3.4: a job that succeeded afterwards kept the host process alive, and a job in a worker thread was recorded as failed. The README's shutdown section states what BullMQ does with the child process. A processor still loading its file when the drain budget ends keeps the host process alive; that was measured with this release and not with 1.2.29. On a BullMQ whose `Worker` has no sandbox function to wrap, nothing is dropped and the registration logs `QUEUE_SANDBOX_SHUTDOWN_UNGUARDED`.

### Changed

- An internal function takes its extra option names as separate arguments, with nothing a caller can observe.
- **The main entry bundle is larger.** The brotli budgets of `dist/server/index.mjs` and `dist/server/index.cjs` were raised to 22,547 B and 22,628 B.

#### Apply to a derived backend

- A sandboxed job that outlasts `drainTimeoutMs` is not recorded by the instance that is shutting down, as completed or as failed: it stalls and may be run again. Make its processor idempotent, and size the process manager's kill timeout for BullMQ's wait of about 30 s on a child process; from BullMQ 6.6.1 the same wait applies to worker threads.
- The declarations add the optional `WorkerOptions.maxStalledCount`. A host that already passed a `maxStalledCount` in the worker `options` had it ignored; it now reaches BullMQ, and a value that is not a whole number of `0` or more refuses the registration with `WORKER_REGISTRATION_FAILED`.
- A host that registered a processor through a value without the class's prototype in its chain, such as a hand-built `{ constructor: EmailProcessor, ... }` in a `useValue` provider, gets no worker for it now, and nothing is logged. Provide the class or an instance of it, or register the worker with `WorkerRegistry.register()`.

---

## [1.2.29] — 2026-11-25

Against 1.2.28 the declarations are unchanged; the runtime of the main entry changes.

### Fixed

- **A `@Processor` provided again under a `useExisting` alias no longer refuses the boot.** Discovery listed the one instance once per token and the second visit threw `queue.duplicate_processor`. An instance is now one processor however many tokens name it; two different instances that claim one queue still refuse. A provider whose factory returns a wrapper object whose `constructor` is not the `@Processor` class is still not registered, and nothing is logged.

### Changed

- **The main entry bundle changes.** Beside the fix above it carries rewrites that change nothing a caller can observe, and no size budget moves. Every other file under `dist`, the declarations included, is byte-identical to 1.2.28.

---

## [1.2.28] — 2026-11-25

### Fixed

- **A second copy of `reflect-metadata` loaded after the library is no longer refused.** The prototype guard compared every own key of `Reflect`, and `reflect-metadata` 0.2 defines its own functions on `Reflect` again when a second copy loads, so a host with two copies was refused at module boot with `INVALID_OPTIONS`. For `Reflect` only the keys the language defines are compared; replacing any of them is still refused, and every other built-in is compared on all its keys as before.
- **A `get` or a `set` planted on `Object.prototype` no longer makes `forRoot` throw a raw `TypeError`; the boot refuses it with `INVALID_OPTIONS`.** `Object.defineProperty` reads those names off a descriptor through the prototype chain, so the property definitions of the options snapshot, the resolved options and the host-error `cause` threw `Invalid property descriptor` while one was planted. Their descriptors now have no prototype: `forRoot` returns the module, and the module's boot is refused with the library's own `queue.invalid_options` like any other planted key. The promise the bounded wait awaits takes its own `constructor` through a descriptor with no prototype as well, so a `get` or `set` planted on `Object.prototype` is not read into that definition.
- **The declared type of `BymaxQueueModule` carries its documentation again.** Its JSDoc block, with the two registration examples, was dropped from the declarations in 1.2.27.

### Changed

- **The main entry bundle is larger.** The builder of the descriptors with no prototype and the `Reflect` baseline are new runtime code, so the size budget of the main entry was raised to fit it. The declarations change only in comments (the `BymaxQueueModule` JSDoc), not in a type, an export or a signature.

---

## [1.2.27] — 2026-11-20

Against 1.2.26 the declared types gain `ConnectionResolver.ping`, whose return type is not exported by name (see the note below); the runtime of the main entry changes.

### Fixed

- **A host logger that throws no longer escapes from the library.** A logger set with `app.useLogger` runs inside the listener of an `error` event, a shutdown step or a failure path, where a throw ended the process or failed the code that was reporting. A promise that such a logger returns is out of reach: Nest's `Logger` drops it before it reaches the library, so the rejection of an asynchronous transport becomes an unhandled rejection and ends the process with exit code 1 unless the application handles `unhandledRejection`.
- **An observer that awaits the operation and resolves with nothing no longer replaces the result with `undefined`.** The result of the enqueue or of the attempt is returned in that case.
- **A switch that is not a boolean is refused at setup, and no longer deletes waiting jobs at shutdown.** `shutdown.drainOnShutdown: process.env.X` arrives as the string `'false'`, which is truthy, so the shutdown ran `drain()` and removed every waiting job of the queues the process had used. Every switch must be a boolean or absent; `null`, a string or any other value is refused, naming the option and the type and never the value (`INVALID_OPTIONS` for a switch of the module, `WORKER_REGISTRATION_FAILED` for a worker's `autorun`). A `null` in these places was read as not given before; it is now refused.
- **A key planted on `Object.prototype` is no longer read as an option.** A `drainOnShutdown`, a whole `shutdown` group, an `enabled` or a `prefix` added to the root prototype answered for every group that did not hold it. A value found only there reads as absent; a getter of a class of your own and an object of another realm are still read, and so is a Proxy that answers by its `get` trap, unless the root prototype holds the same name. The names of a bulk entry, the parts of a connection, an observer's hooks and the configuration handed to a worker are read the same way, and a connection resolver reads a snapshot of the options of `forRootAsync`. The root is recognised by its place in the chain, with no property of it read, because a root whose `constructor` was overwritten is still the root; so a key held only by an ancestor you built with no prototype is not read either, since it cannot be told from the root. The copies of the options carry no prototype, so a planted key is not inherited by what goes on to BullMQ.
- **The options a host hands over are read once, under a guard, and none is dropped.** A getter or a Proxy trap that threw surfaced as the host's own error; it is now refused with `INVALID_OPTIONS` (`WORKER_REGISTRATION_FAILED`, `INVALID_REPEAT_OPTIONS` or `BULK_ENQUEUE_FAILED` for a worker, a schedule or a bulk list) and keeps the error as the `cause`. The connection, the queue options, the options of a worker, the schedule and template of a job scheduler and the jobs of a bulk enqueue are copied when they are read, so a `url` checked as one value is no longer connected as another. A bulk list is copied by index with its length read once: an `Array` subclass whose `map` returned nothing sent nothing and refused nothing. The job options are read by every key BullMQ's `JobsOptions` has, so a `deduplication` or a `lifo` defined as a getter or a hidden field reaches BullMQ.
- **An observer whose hook cannot be read no longer fails the enqueue or the attempt.** A trace hook whose getter threw, or that was not a function, failed the operation with the host's own error. It is read once inside the registry and logged as `QUEUE_OBSERVER_FAILED`, and the operation runs.
- **An attempt that BullMQ cannot classify is reported as neither retried nor failed.** A processor that throws `null`, `undefined`, or a value whose `message`, `name` or prototype lookup throws, makes BullMQ throw inside its own failure handling. Measured against a real Redis with `attempts: 3`: the job stayed active with `attemptsMade` 0, nothing was retried and nothing failed. The observers were told `retried` or `failed`; they are now told nothing, as for a job handed back to BullMQ.
- **A replaced `Promise` static, or a planted `then`, no longer answers in the place of the bounded waits.** The bounded waits were built on `Promise.race` and an async return, so a replaced `Promise.race` or `Promise.resolve`, or a `then` planted on `Object.prototype`, `Array.prototype` or `Function.prototype` that erased itself when read, could answer in the work's place: a hung Redis reported `up`, a failed work resolved. Each wait is now one native promise made from the intrinsic constructor taken when the library loaded, settled by an `await` of the work through an object with no prototype, with the timer armed after the wait on the work has started and the prototype guard run immediately before each decision `await`. The readiness check and the teardown run it at entry, not only at boot: a refusal there is logged as `QUEUE_GUARD_REFUSED` and fails closed (`down`, or the client is disconnected); `withDeadline` rejects with the refusal. The joins and the relay of a job's outcome to BullMQ no longer go through `Promise.all`, `.then` or `.finally`: they wait through `await` on promises that carry the intrinsic `constructor`. The promise an observer's hook is handed for the operation is a separate one that mirrors a private record of how the operation ended, so what a hook does to it does not change what the registry reports. The return of `withDeadline`, of the command wrapper, of the verdict of a job and of the relay of its outcome is guarded after the last call that runs host code, and the promises the library awaits from BullMQ take the intrinsic `constructor` first. A native promise that holds a `constructor` of its own that is not the intrinsic one, and cannot be replaced, is refused with `INVALID_OPTIONS`, and so is loading the library after a host replaced the intrinsic `Promise` constructor. A prototype left polluted by a trace hook is refused before the observers are told the attempt completed; one left polluted by a `jobFinished` hook fails the attempt after they were told `completed`. A hook's `resolve` of its own result, and the return of an async function, still read the `then` of what they resolve with, which only the prototype guard watches.

### Added

- **A polluted `Object.prototype` is refused.** BullMQ and ioredis read names off objects they build that the library never set, so a key planted on `Object.prototype` redirected or reconfigured the Redis connection (a planted `path` or `tls`). Before a client is built or connects, the library refuses while `Object.prototype` holds a string key beyond the standard ones, or a standard method that was replaced: `INVALID_OPTIONS` with the count of keys, never a name or a value. It is checked at boot, before every `enqueue`, `enqueueBulk`, scheduler upsert and flow add, before every job an in-process worker runs (not a sandboxed worker, which BullMQ runs from a file; a refused job goes back to the delayed set for five seconds instead of failing, so a planted `removeOnFail` cannot delete it), and in the tick that opens each socket of a connection the library owns, on every reconnect, including the connections BullMQ duplicates for workers and queue events; with Sentinel the client and each duplicate of it are built lazy and their connector is guarded, and so is each client that connector opens to ask a sentinel for the master, which carries the sentinel password. After a client is built, the options of a client the library opens carry an own `undefined` for every option name ioredis reads, so a key planted later is not read, and the listener table of each socket the library opens is cut from `Object.prototype`; the own `undefined` does not help for a key planted before the build, because ioredis copies an enumerable planted key into any option that holds `undefined`. A client you pass in is checked at the calls above, not at its own reconnects.

- **The options a host injects are a copy.** `BYMAX_QUEUE_OPTIONS` resolves to the validated snapshot of the module options, never the object the host passed. With `forRootAsync` the snapshot is an object with no prototype; with `forRoot` Nest's builder copies it into a plain `Object`, so it has the usual prototype. `BYMAX_QUEUE_RESOLVED_OPTIONS` is a plain `Object` on both paths. A host that injects either reads its fields as before, and the discovery of processors skips an object that has no constructor.
- **The refusal also covers the built-ins the options and job paths call.** While `Object`, `Reflect`, `Array`, `Number`, `String`, `Function`, `Symbol`, `JSON`, `Set`, `Map`, `RegExp`, `WeakMap`, `WeakSet`, `Boolean`, `BigInt`, a prototype of them, the prototype of an Array, Set, Map or String iterator, the iterator prototype above them, or the global that names one is not what it was when the library loaded, the library refuses with the same count-only `INVALID_OPTIONS` (`Promise` and `Date` are left out; a test suite that spies on `JSON.stringify` or another baselined built-in is refused until the spy is restored); the refusal also counts every symbol key on `Object.prototype` (a planted `Symbol.iterator` changes how objects are iterated), except the non-enumerable registry key Jest puts there; the refusal itself is built when the library loads; the guard runs again when the handler of an in-process worker settles and in the turn that makes each `QueueService` Redis call and each flow `add`; and the options of a worker and of each job an in-process worker runs carry an own `undefined` for every name BullMQ reads while it finishes a job, so a key planted while such a handler runs cannot delete a job another producer enqueued. The jobs of a sandboxed worker get neither the per-job guard, nor the job-option shadow, nor the settle guard.
- **The refusal of a polluted `Object.prototype` runs on the built-ins as they were when the library loaded**, so replacing `Object.getOwnPropertyNames`, a method of `Array.prototype` or `Set.prototype`, or `Reflect.apply` after the import cannot blind it.
- **`QUEUE_GUARD_REFUSED` (error, fields `site` and `err`)** is logged when the prototype guard refuses on a path that cannot throw: the readiness ping (`site: 'health'`) and the teardown (`site: 'teardown'`).

### Changed

- **The main entry bundle is larger.** The guarded reads and copies of the options a host hands over are new runtime code: the brotli budget of `dist/server/index.mjs` was raised to fit it, and `pnpm size` holds the figure in `scripts/check-size.mjs`. The observability and shared budgets are unchanged.

### Known limits

- A dependency that reads a `Promise` static inside its own code (ioredis, BullMQ) is outside what the library's code can cover; only the library's own waits are built without statics. ioredis builds the promise of each command with the global `new Promise`, so a host that replaces `globalThis.Promise` with one that settles at once makes the readiness ping report `up` whatever Redis answers (one that never settles ends the wait as `down`).
- Code running concurrently that plants a `then` and erases it again between the entry check and the work's own resolution cannot be seen afterwards.
- The guard watches the engine's intrinsic `Promise`, not the `globalThis.Promise` binding. Every promise the library builds itself comes from the intrinsic constructor, so a replaced binding decides none of them, and a scan in the test suite fails on any `new Promise` that is not listed; the promises that dependencies and host handlers return are not the library's to build.
- The intrinsic `Promise` constructor is recognised by its `prototype` and by its native source text, read in a fresh realm. A replacement that reproduces both is not told apart from it.
- `Promise[Symbol.species]` is not checked. Code in the process that replaces the species of the intrinsic constructor changes what `then` builds, and the guard does not look at it.
- A `then` planted on a prototype other than `Object.prototype`, `Array.prototype` or `Function.prototype` is not looked for. Code in the process is trusted as in Node; see the threat model in `SECURITY.md`.
- A handler that returns a thenable that is not a native promise is awaited as the host built it: its `then` decides the result, and the library can only guard before and after the await.
- The rejection of a native promise that cannot take an own `constructor` (a frozen, sealed or non-extensible promise, or one whose own `constructor` is locked) is heard through `Promise.prototype.constructor`, so a host that makes that read throw leaves such a rejection unheard.

#### Apply to a derived backend

- `ConnectionResolver` gains `ping(timeoutMs, signal?)`, which resolves to `{ status: 'up' | 'down', details: { mode } }` (an object with no prototype; the type is not exported by name, so use `Awaited<ReturnType<ConnectionResolver['ping']>>`) and rejects only when the connection is not initialised. `QueueHealthIndicator.check` delegates to it; a host that built its own indicator over `getClient().ping()` can call it instead.
- A refusal of the prototype guard during the verdict of a bulk (`enqueueBulk`, `FlowService.addBulk`) now rejects with `INVALID_OPTIONS`, where it used to be reported as `BULK_ENQUEUE_FAILED` with the landed and failed sets: those sets are not read once the guard has refused. Only a polluted prototype or a replaced built-in reaches it.
- `QUEUE_GUARD_REFUSED` is a new log event; a pipeline that alerts on the library's error events should include it.

## [1.2.26] — 2026-11-20

Against 1.2.25 the declared types of the main entry gain the observer types and `QueueObserverRegistry` (see the note below), and a new optional subpath `@bymax-one/nest-queue/observability` is added; the built package also differs in the error message of `INVALID_OPTIONS`, in how module options are read, and in the shape of the library's log lines.

### Added

- **Observability, as an optional subpath.** `@bymax-one/nest-queue/observability` exports `BymaxQueueObservabilityModule`, `QueueMetricsContributor`, `QueueHealthIndicator` (named `queue`, exported with `QUEUE_HEALTH_INDICATOR_NAME`) and `QueueTracingObserver`. Metrics: `bymax_queue_jobs_total{queue,outcome}` (`completed`, `failed`, `retried`; there is no `dead_lettered`, since a dead-letter queue is a README recipe and not something the library knows), `bymax_queue_job_duration_seconds{queue}` and `bymax_queue_depth{queue,state}` (read from the cached `MetricsService` snapshot, empty while `metrics.enabled` is off). Spans: `queue.enqueue` and `queue.process`, whose attributes are `bymax.queue.name` and, for an attempt the processor handed back to BullMQ, `bymax.queue.outcome`, with no error status; the W3C trace context of the enqueue span is stored with the job in `opts.telemetry.metadata`, apart from its data, and the worker continues it, so a request, its job and the work the job does are one trace. With no OpenTelemetry SDK nothing is stored. BullMQ's own `telemetry` option, when set, keeps its metadata. The readiness indicator sends one bounded `PING` and reports no error text. `@bymax-one/nest-core ^1.6.10`, `prom-client ^15` and `@opentelemetry/api ^1.9` are optional peers, needed only to import this subpath; the main entry imports none of them.
- **`QueueObserverRegistry` and the observer types** (`QueueObserver`, `JobFinishedEvent`, `JobOutcome`, `QueueObserveInfo`, `TraceCarrier`) in the main entry, so a host can register its own observer: hooks wrap the enqueue and each attempt of a job and hear how an attempt ended.

### Fixed

- **A module option that holds `undefined` or `null` no longer overwrites its default.** `defaultJobOptions: { attempts: undefined }` was spread over the library defaults and left `attempts` unset, so a job was tried once instead of three times, with nothing reported. A key that holds `undefined` or `null` is now not given, in `defaultJobOptions`, `flows`, `metrics` and `shutdown`, and is dropped before validation and before the defaults are applied. Each known key of a group is read by property access, so a getter on a class instance counts as a value and is validated and applied, and the options are read once, so a getter that answers differently the second time cannot pass validation with one value and be applied with another.
- **A flow that is not well formed is refused with a typed error, and the options of a call are read once.** `FlowService.add` and `addBulk` took a tree as BullMQ does: a `null` tree or child, `children` that is not an array, or a node that holds itself or one of its ancestors failed with a `TypeError` or walked a loop without end. They now refuse with `INVALID_OPTIONS` (400) naming the node by its path (`flow.children[1] must be an object, received null`, `flow.children must be an array, received a string`, `flow.children[0].children[0] repeats a node above it, a loop`), with the type of the value and nothing else. The same node used twice without being its own ancestor is still accepted. `enqueue`, `enqueueBulk`, `FlowService.add` and `addBulk` also read the options of each job, and the objects they hold, once, check that copy, and send that copy to BullMQ, so a getter that answers differently the second time cannot pass the check with one value and be stored with another. An own `__proto__` key in options read from JSON is kept as a plain key and no longer sets the prototype of the copy.
- **The `cause` of a library error no longer carries the failed command.** The ioredis reply error behind a `CONNECTION_TIMEOUT`, a refused `FlowService.addBulk` and a failed `enqueueBulk` holds the command, whose arguments hold the job's data, so a serialised exception or a log line could print a payload. Such a cause now keeps only its name and message, as `STORAGE_FULL` already did. An error with no command (a refused connection, a timeout) is kept as it is.
- **The message of `INVALID_OPTIONS` no longer says "Invalid module options" for a refusal that is not about the module.** A per-job option, a `getJobs` window and a bootstrap refusal share the code, so the message is now "Invalid options".
- **An observer that fails no longer fails the job.** An `async` `jobFinished` that rejected left an unhandled rejection, which ends a Node process that has no handler; it is now logged as `QUEUE_OBSERVER_FAILED`. The same holds for `traceEnqueue` and `traceProcess`: an observer that throws or rejects no longer fails the enqueue or the attempt, which still runs once, and the error of the operation itself reaches the caller as it is. Each observer receives its own frozen copy of the `jobFinished` event.
- **An `UnrecoverableError` from another realm is counted as `failed`.** The count read it with `instanceof Error`, which is false for an error built in a vm context or by a second copy of the package, so the attempt was counted `retried`; BullMQ reads the name, and so does the count now.
- **The README no longer says there is no Prometheus export or that there are two subpaths,** and it states what the depth gauge costs.

### Changed

- **The library's log lines are objects.** Each operational log line is now `{ event, message, ...fields }` handed to the Nest `Logger`, with the library's own text in `message`, fields of closed or numeric values only, and, when an error caused the line, that error as the value under `err` instead of its text interpolated into the message.
- A flow tree whose node is shared by several parents is checked and copied once, so a tree that reuses one child definition at every level costs the number of nodes, not the number of paths to them.
- The README says that `enqueueBulk` is not atomic: when it rejects, for example with `STORAGE_FULL`, some of its jobs may already be stored, so retry it with stable `jobId`s.

#### Apply to a derived backend

- `defaultJobOptions: { attempts: null }`, and the same for `delay`, `priority`, `backoff`, `removeOnComplete` and `removeOnFail`, was refused at bootstrap with `INVALID_OPTIONS` (`received null`) in 1.2.25 and is now accepted as "not given", like `undefined`. A `null` nested inside a value (`backoff: { delay: null }`, `removeOnFail: { count: null }`) is still refused.
- `FlowService.add` and `FlowService.addBulk` throw `INVALID_OPTIONS` (400, `details: { reason }`) for a tree that is not well formed, where they used to throw a `TypeError` or loop: a node that is not an object, `children` that is not an array, a node that is its own ancestor. They send BullMQ a copy of the tree, and `enqueue` and `enqueueBulk` a copy of the options, so a host that relied on BullMQ reading its own objects (a getter that changes, a node mutated while the call was pending) now gets the values the call checked.
- A host that read `.cause` of a `CONNECTION_TIMEOUT`, of a `BULK_ENQUEUE_FAILED` from `enqueueBulk` or `FlowService.addBulk`, to read `.command` off the ioredis error gets an error with the same name and message and no `command`.
- `QueueObserverRegistry` and the observer types are new exports of the main entry; `QueueService`, `FlowService` and `WorkerRegistry` take it as an optional last constructor parameter, which Nest provides. A host that constructs them by hand needs no change.
- A host or a log pipeline that matched the text of one of the library's log lines as a plain string receives an object now: read `message`, or match on `event`. A test that asserted "this text was not logged" against the old string must assert against the object, or it passes without checking anything. A pipeline that read the text of an error out of the message now reads the error itself from `err`.
- A host that matches on the text of the `INVALID_OPTIONS` message ("Invalid module options") needs the new text; branch on `code`, which is unchanged.

---

## [1.2.25] — 2026-11-17

Against 1.2.24 the declared types change: `QUEUE_ERROR_CODES` and the `QueueErrorCode` union gain members (see the note below).

### Fixed

- **`defaultJobOptions` is validated at setup, so a retention cap cannot be switched off by a typo.** BullMQ takes these values as they come: a `count` of `-1` or `1.5` on `removeOnComplete` or `removeOnFail` kept every job, which silently removed the cap that keeps Redis bounded, and `NaN` or `Infinity` in `attempts`, `backoff.delay`, or a `removeOn*` count failed with a raw serialisation error on the first job. `BymaxQueueModule.forRoot` and `forRootAsync` now refuse, with `INVALID_OPTIONS` naming the option and what it received (a finite number itself, `null`, or otherwise only a description of its type, never any other value): a value that is not a whole number `>= 0` a double holds exactly (`1e300` and `2 ** 53` are refused) in `attempts`, `delay`, `priority` (also above BullMQ's ceiling), `backoff` (a number, or `backoff.delay`), `removeOnComplete` and `removeOnFail` (a number, or their `age` and `count`), and a `backoff.jitter` outside 0 to 1. `true` and `false` stay valid for `removeOn*`; to keep every job say `false`, not `-1`.
- **A custom `jobId` equal to one of a queue's own Redis key names no longer corrupts the queue.** BullMQ stores a job at `<prefix>:<queue>:<jobId>` and checks neither the name nor the key's type, so the id `active`, `completed`, `failed` or `delayed` was added but overwrote the structure of that name (`getMetrics` then threw `WRONGTYPE` for the whole queue), `wait`, `events`, `id` and `marker` made the add itself throw it, and `meta` left a job that was never queued. The other names are keys BullMQ writes and reads as well, so they are refused too. `enqueue`, `enqueueBulk`, `FlowService.add` and `FlowService.addBulk` (the root and every descendant) now refuse such an id with the new code `queue.invalid_job_id` (400, `details: { field: 'jobId' }`, never the value, which often comes from request data), before BullMQ is called. `QueueService.getJob` answers `null` for such an id without a Redis call, as for any id that is not stored. The names are read from BullMQ's `QueueKeys` of the installed version, not listed by hand, and ids BullMQ already refuses (one with a `:` other than the three-part form, or one that is a whole number) are left to it.
- **`FlowService.addBulk` no longer resolves with ids of trees that were never stored.** `FlowService.addBulk` used BullMQ's `FlowProducer.addBulk`, which reads each tree's result as `[error, id]` and skips a tree whose result is an error (reported upstream as [taskforcesh/bullmq#5147](https://github.com/taskforcesh/bullmq/issues/5147)), so when Redis refused the bulk (out of memory, or any script error) it resolved with the ids it had built and stored nothing. It now adds each tree on its own, one `add` call per tree with a bounded number in flight, starts no further tree after the first failure, and rejects with `details: { operation, landed, failed, notStarted, unknown }`, arrays of indexes into the batch: `landed` was stored, `failed` was rejected, because Redis refused it or the connection was down, and may have left child jobs that a worker processes without their parent, `notStarted` was never handed to `add`, `unknown` was in flight when `enqueueTimeoutMs` passed, or its command timed out, and may still land.
- **A bad option on any job of a flow, or on `enqueue` and `enqueueBulk`, is refused before anything is stored.** BullMQ's `FlowProducer.add` resolves with the node of a child it could not store (reproduced on bullmq 6.3.4 and 6.7.7, with `delay: Infinity` or `NaN` on a child: the root is stored, the child is not, and the parent then runs without it), while `Queue.add` rejects the same value. `enqueue`, `enqueueBulk`, `FlowService.add` and `FlowService.addBulk` now check the options of every node (the root and each descendant, however deep) with the same rules as `defaultJobOptions`, before the first Redis call, and refuse with `INVALID_OPTIONS` (400) naming the option and the node (`flow.children[0].children[1].opts.delay`, `jobs[3].options.attempts`, `flows[1].opts.priority`), a finite number as it is and anything else by its type only. A `parent.id` that is one of the queue's own key names is refused like a `jobId`, with `details: { field: 'parent.id' }`. A flow that is refused stores nothing, in any tree of a bulk.
- **A Redis that is out of memory is reported as `STORAGE_FULL` (503), not as a raw Redis error.** A write refused under `maxmemory` with `noeviction` reached the caller as an `OOM command not allowed` reply from ioredis, with no status. Every call that writes now rejects with `queue.storage_full` (details `{ operation, reason: 'out_of_memory' }`, never Redis's text, its name and message kept as `.cause`), and `enqueueBulk` no longer wraps it in `BULK_ENQUEUE_FAILED`. Reads keep answering. The `cause` holds only those two because the ioredis error carries the failed command, whose arguments hold the job's data, and a serialised exception or a log line must not print it.

#### Apply to a derived backend

- `QUEUE_ERROR_CODES` also gains `STORAGE_FULL` (`'queue.storage_full'`, 503): map it as an unavailable backing store, and consider alerting on it; it means an operator has to free memory.
- `FlowService.addBulk` now rejects when any tree fails, where it used to resolve, and a failure is `STORAGE_FULL`, `CONNECTION_TIMEOUT` or `BULK_ENQUEUE_FAILED` (500) with `details: { operation, landed, failed, notStarted, unknown }`. A host that retried the whole call on error must retry `notStarted` and `failed`, and `unknown` only with a stable `jobId`. It also now makes one BullMQ call per tree, so a host that counted calls on the producer sees one per tree.
- `enqueueBulk` passes `STORAGE_FULL` through instead of wrapping it in `BULK_ENQUEUE_FAILED`, as it already did for `CONNECTION_TIMEOUT`; `upsertJobScheduler` reports an out-of-memory refusal as `STORAGE_FULL` where it used to propagate the raw reply.
- `QUEUE_ERROR_CODES` gains `INVALID_JOB_ID` (`'queue.invalid_job_id'`), so the `QueueErrorCode` union gains a member: a `switch` over it that must be exhaustive needs a case, and a host that maps codes to statuses should map this one to 400.
- `enqueue`, `enqueueBulk`, `FlowService.add` and `FlowService.addBulk` now throw `INVALID_JOB_ID` for a reserved id where they used to throw a raw Redis error or return a job that was never queued. A host that builds job ids from request data gets a 400 for such an id instead of a 500 or a silent loss; the names are BullMQ's own queue key names, read from the installed version.
- `QueueService.getJob` returns `null` for such an id instead of reading the key.
- `enqueue`, `enqueueBulk`, `FlowService.add` and `FlowService.addBulk` now throw `INVALID_OPTIONS` (400, `details: { reason }`) for a per-job option BullMQ would drop or fail on: an `attempts`, `delay`, `priority`, `backoff` or its `delay`, or `removeOnComplete` and `removeOnFail` value that is not a whole number `>= 0` (a priority above 2 097 151, or a jitter outside 0 to 1, also), on any node of a tree. A host that passed such a value, and got a tree whose child was missing, now gets the refusal. A `parent.id` that is a reserved id is refused with `INVALID_JOB_ID` (`details: { field: 'parent.id' }`).
- These job ids were passed to BullMQ by 1.2.24 and are refused by `enqueue`, `enqueueBulk`, `FlowService.add` and `FlowService.addBulk` now: `de`, `limiter`, `paused`, `pc`, `prioritized`, `repeat`, `stalled`, `stalled-check` and `waiting-children`. A host that used one as a business key needs another id.
- A flow tree that fails after validation (Redis refused it, or the connection dropped) rejects `FlowService.addBulk` with the other trees stored, as above. A host that retries the whole call creates duplicates unless it uses stable `jobId`s: resend only the trees listed in `notStarted`, and the `failed` ones, with a stable `jobId`.
- The cause of a `STORAGE_FULL` error is no longer the ioredis error but a plain `Error` with its name and message; a host that read `error.cause.command` gets `undefined`.
- The README's dead-letter recipe now writes `{ original: job.data, failedReason: job.failedReason }` as the dead-letter job's data, where it wrote `job.data` itself, so a consumer of the dead-letter queue reads `data.original` and `data.failedReason`. A host that copied the recipe keeps working unchanged; change the consumer only when you adopt the new shape.
- `forRoot` and `forRootAsync` now throw `INVALID_OPTIONS` (500, at bootstrap) for a `defaultJobOptions` value that is not a whole number `>= 0` where one is required (`attempts`, `delay`, `priority` (also above 2 097 151), `backoff` and its `delay`, the `age` and `count` of `removeOnComplete` and `removeOnFail`), for a `backoff.jitter` outside 0 to 1; before, they were accepted and failed on the first job or, for a `removeOn*` count of `-1` or `1.5`, silently kept every job. A host that kept every job with `count: -1` must say `removeOnComplete: false` (or `removeOnFail: false`).

---

## [1.2.24] — 2026-11-17

Documentation only. Against 1.2.23 the published package differs in `README.md`, `CHANGELOG.md` and `package.json`; `dist/` and the declared types do not change.

### Fixed

- **The dead-letter recipe in the README could not dead-letter a job.** It built the job id as `dlq:${job.id}`, which BullMQ refuses (`Custom Id cannot contain :`), so the enqueue threw inside the `failed` listener and the job never reached the dead-letter queue. It now uses `dlq-${job.id}`. Its test for "retries exhausted" compared `attemptsMade` with `attempts`, which a job that fails with `UnrecoverableError` on its first attempt never satisfies; it now asks BullMQ what it did with the job (`failed`, or `unknown` when `removeOnFail` already removed it), which also covers an error BullMQ recognizes by its name alone.

### Changed

- The production checklist now asks for Redis `maxmemory-policy noeviction` and for persistence where queued jobs must survive a Redis restart, and the stuck-jobs section says that a stalled re-run does not count against a job's `attempts`.

---

## [1.2.23] — 2026-11-14

Documentation only. Against 1.2.22 the published package differs in `CHANGELOG.md` and `package.json`; `dist/` and the declared types do not change.

### Changed

- **The changelog preamble no longer says that the package follows Semantic Versioning.** It now states the policy that applies: versioning is not strict SemVer while the API is pre-stable, breaking changes ship in minor and patch releases, and the `Apply to a derived backend` note on an entry is the compatibility contract, so read it and not the version number.

---

## [1.2.22] — 2026-11-14

Against 1.2.21 the declared types do not change.

### Fixed

- **A process no longer lingers about 2 s after shutdown when Redis is down.** Closing a client that is reconnecting calls `disconnect()`, which arms ioredis's teardown timer (`disconnectTimeout`, 2 000 ms by default); only the stream's `close` clears it, and a client whose stream has already closed never emits another, so the process exited that long after the close. The connection the library opens (Mode B) is now created with `disconnectTimeout: 1`, and the worker and queue-events connections duplicated from it inherit it. A value you set in `connection.options` wins. One behaviour changes with it: a forced `disconnect()` on a client that has an open stream, including the one ioredis makes before it reconnects, now destroys the socket after 1 ms instead of after up to 2 s, so a half-written command on that socket is dropped sooner.

#### Apply to a Mode A client

- A client you pass in keeps its own `disconnectTimeout`, and the connections duplicated from it inherit that value. Set `disconnectTimeout` on that client if you want the same exit time.

---

## [1.2.21] — 2026-11-14

Against 1.2.20 the declared types change in one place: `ConnectionResolver.teardown` takes an optional `timeoutMs`.

### Changed

- **Shutdown no longer waits on a frozen Redis for as long as the command deadline.** The library-owned client's `quit()` was awaited with no bound of its own, so against a Redis that answers nothing it ended only at ioredis's command deadline (`commandTimeoutMs`, 5 s by default), and a host that raised that option lengthened every shutdown by the same amount. The quit is now bounded by what is left of the shutdown budget (`shutdown.drainTimeoutMs`, counted from the start of the drain), and never less than one second, so a healthy Redis still answers it; a quit that fails or is unanswered at the bound is followed by a disconnect, unless the client has already ended. With the defaults nothing changes (the budget is 30 s, longer than the command deadline).

#### Apply to a derived backend

- If you replace `ConnectionResolver`, give `teardown` an optional `timeoutMs` and honour it: the lifecycle now calls `teardown(timeoutMs)`.

---

## [1.2.20] — 2026-11-14

Against 1.2.19 the declared types do not change; one JSDoc comment in the declarations does (`waitReady`).

### Changed

- **A failed startup no longer reports an error code in the response.** The startup-budget `CONNECTION_TIMEOUT` carried `details: { timeoutMs, lastErrorCode }` and a refused credential `CONNECTION_INVALID` carried `details: { lastErrorCode }`, with a socket code such as `ECONNREFUSED` or a reply keyword such as `WRONGPASS`. Both told an HTTP client about the backing service's network state or credentials. The timeout now carries `{ timeoutMs }` and the refusal `{}`; the last error is the exception's `cause`, and the client's error listener has already logged it. The status and the code of the exception are unchanged.
- **A failed bulk enqueue and a failed worker registration no longer put the text of the underlying error in the response.** `BULK_ENQUEUE_FAILED` (the failure of the call itself, status 500) and `WORKER_REGISTRATION_FAILED` (a `Worker` that could not be constructed) carried `details.cause`, the raw message of the driver or BullMQ error, which can name the host or the server. The enqueue failure now carries `{ operation: 'enqueueBulk' }` and the registration failure `{ queueName }`; the error itself is the exception's `cause`. A spec reads every `new QueueException(` in the source and fails when one puts an error text or a cause in its details.

### Documentation

- `waitReady` no longer says its rejection carries the last error's code.

#### Apply to a derived backend

- If you read `details.lastErrorCode` of a startup failure, read the exception's `cause` (or the log line) instead.
- If you read `details.cause` of a `BULK_ENQUEUE_FAILED` or `WORKER_REGISTRATION_FAILED` exception, read the exception's `cause` instead; it is the original error, no longer a string.

---

## [1.2.19] — 2026-11-14

Against 1.2.18 the declared types do not change.

### Fixed

- **The response of a startup that ended because Redis was unreachable no longer carries the error code.** The `CONNECTION_INVALID` it was reported with had `details: { lastErrorCode: 'ECONNREFUSED' }`, the low-level cause in the response body. The new `CONNECTION_TIMEOUT` carries only `operation` and `reason`; the error is the exception's `cause`.

### Changed

- **A Mode B client that ends because Redis could not be reached is now `CONNECTION_TIMEOUT` with status 503, not `CONNECTION_INVALID` with 500.** With `retryStrategy` returning `null` the first failure ends the client before it is ready. When the last error it raised is a network error (including the `AggregateError` a host with several addresses raises) or the command timeout of the ready check, a retry may help, which 503 says. `details` carries `operation: 'connect'` and `reason: 'unavailable'`; the error code is in the exception's `cause`, not in the response. A refused credential, an error that is not one of these, and an end with no error recorded stay `CONNECTION_INVALID` with 500.

### Documentation

- The README error table lists the new cause of `CONNECTION_TIMEOUT`.

#### Apply to a derived backend

- If you branch on the code or status of a startup failure with a `retryStrategy` that returns `null`, a refused or unreachable Redis is now `queue.connection_timeout` (503) where it was `queue.connection_invalid` (500).

---

## [1.2.18] — 2026-11-14

Against 1.2.17 the declared types do not change; one JSDoc `@example` line in the declarations does.

### Fixed

- **A failed Mode B startup no longer keeps the host process alive two seconds longer than needed.** When the connection ended before it became ready, the library called `disconnect()` on a client that had already ended. ioredis arms a 2 s teardown timer on `disconnect()` and clears it only when the stream emits `close`; the stream of an ended client had already closed, so the timer was left running. Every `disconnect()` of the library now goes through one guard that skips a client already in `end`, and a spec fails when a source file calls `.disconnect(` anywhere else. Measured against a port nothing listens on: the process exits 4 ms after the client ends, and 2004 ms when `disconnect()` is called after it.
- **`metrics.cacheTtlMs` refuses what is not a whole number.** `NaN` passed the `>= 0` check and silently turned the cache off; fractions and an infinite value are refused too, with `INVALID_OPTIONS`.

### Documentation

- The `QueueException` example shows `CONNECTION_TIMEOUT` with the status 503 it carries since 1.2.17.

#### Apply to a derived backend

- If you pass `metrics.cacheTtlMs` as a fraction or `NaN`, startup now throws; use a whole number of milliseconds, `0` to disable caching.

---

## [1.2.17] — 2026-11-14

Against 1.2.16 the public declarations do not change; the HTTP status some errors carry does.

### Changed

- **`CONNECTION_TIMEOUT` now carries HTTP status 503, not 500.** It is thrown when a Redis command times out, when a call gets no answer within `enqueueTimeoutMs`, when the owned connection is down, and when the owned connection does not become ready within `connectionReadyTimeoutMs`. Redis being unavailable is a condition a retry may clear, which 503 says and 500 did not.
- **A batch over the 1000 cap is now a 400.** `enqueueBulk` and `FlowService.addBulk` still reject it with `BULK_ENQUEUE_FAILED`, but the status is 400 because the caller sent too much; a failure of unknown cause inside the call stays 500.
- The README error table lists every status a code can carry and says why. `CONNECTION_INVALID`, `INVALID_OPTIONS` from module options, `WORKER_REGISTRATION_FAILED` and `DUPLICATE_PROCESSOR` stay 500: they are configuration or wiring faults in the host.
- A spec fails when a throw site carries a status its code is not listed for.

### Documentation

- `commandTimeoutMs` is documented as having no floor: a value shorter than the Redis round trip makes every command fail, so startup fails with `CONNECTION_TIMEOUT` after `connectionReadyTimeoutMs`.
- The `getJobSchedulers` window error now says "schedulers" where it said "jobs".

#### Apply to a derived backend

- If you branch on the HTTP status of a `CONNECTION_TIMEOUT` error, expect 503 where it was 500.
- If you branch on the status of a `BULK_ENQUEUE_FAILED` error for a batch of more than 1000, expect 400 where it was 500.

---

## [1.2.16] — 2026-11-14

Against 1.2.15 the built declarations gain a fifth optional `FlowService` constructor parameter, `enqueueTimeoutMs`; nothing else in the public API changes.

### Fixed

- **Timer-valued options that Node cannot honour are refused at startup.** `shutdown.drainTimeoutMs` and `connectionReadyTimeoutMs` accepted `NaN`, fractions and values above 2 147 483 647 ms; Node reads `NaN` and anything above that limit as a 1 ms timer, so the drain or the startup wait ended at once. Both must now be whole numbers from 1 to 2 147 483 647, like `commandTimeoutMs` and `enqueueTimeoutMs`.
- **Worker options are checked before BullMQ sees them.** `concurrency`, `limiter.max` and `limiter.duration` must be whole numbers (`NaN` passed the range check). `lockDuration` and `stalledInterval` must be whole numbers from 1000 to 2 147 483 647: BullMQ renews a lock at half of `lockDuration`, so under one second the renewal falls inside ordinary event-loop delay and a busy process loses locks it still holds.
- **`getJobSchedulers` has the same window bound as `getJobs`.** BullMQ reads an end index of `-1` as "every scheduler"; the window is now at most 1000 entries and a malformed one is refused with `INVALID_OPTIONS`.
- **`FlowService.add` and `addBulk` are bounded.** Each is held to `enqueueTimeoutMs` and rejects with `CONNECTION_TIMEOUT` (a flow that timed out may still have been added), and `addBulk` refuses more than 1000 flows with `BULK_ENQUEUE_FAILED`, as `enqueueBulk` does.
- **A call waiting for the connection is released when the client ends.** `ConnectionResolver.awaitReady()` kept its callers waiting until their deadline after ioredis had given up reconnecting; they are now released at once and the call reports the real failure.

### Documentation

- A handler that outlives `jobTimeoutMs` no longer counts against `concurrency`; the README says so.

#### Apply to a derived backend

- If you pass `shutdown.drainTimeoutMs` or `connectionReadyTimeoutMs` as a fraction or above 2 147 483 647, or a worker `lockDuration` or `stalledInterval` below 1000, startup or registration now throws; use a whole number in range.
- If you call `getJobSchedulers` with an open or oversized window, request at most 1000 entries per call.
- If you construct `FlowService` yourself, pass `enqueueTimeoutMs` as the fifth argument; it defaults to 10 000.

---

## [1.2.15] — 2026-11-14

Against 1.2.14 the built declarations gain `ConnectionResolver.awaitReady()`; nothing else in the public API changes.

### Fixed

- **A call made while the connection is down now reports the documented error.** With the owned connection's offline queue off, a call on a queue already in use during a refused-connection outage rejected at once with ioredis's plain `Stream isn't writeable and enableOfflineQueue options is false`, so a host retrying on `CONNECTION_TIMEOUT` as documented never retried. It is now `CONNECTION_TIMEOUT` with `details.operation` and `details.reason: 'offline'`, and the ioredis error as `cause`.
- **The first call on a queue no longer waits for Redis without a deadline.** `getMetrics`, `getJob`, `getJobs`, the scheduler calls, `pauseQueue`, `resumeQueue` and `cleanQueue` on a queue name not yet used waited in BullMQ for the client to be ready, with no bound, for as long as the outage lasted. Every `QueueService` call is now bounded by `enqueueTimeoutMs` and rejects with `CONNECTION_TIMEOUT`.
- **Shutdown no longer leaves a worker running after its drain budget.** A handler that never settled kept the worker's lock-renewal timer alive after `app.close()`: the process did not exit by itself and logged `Connection is closed.` repeatedly. BullMQ ignores a forced close once a graceful one has started, so the worker is now paused first and closed with `close(true)` as its first close when the budget runs out. What the abandoned handler produces after the budget, a result or a failure, is dropped, so BullMQ cannot resume the stopped worker and reopen its connection. The handler's own promise still keeps running, since user code cannot be cancelled. A sandboxed worker is the exception: its job runs in a child process the registry cannot wrap, and in a measured run the host process did not exit by itself after the budget ended with such a job still running.

### Documentation

- `enqueueTimeoutMs` is documented as the per-call deadline of every `QueueService` call, and `queue.connection_timeout` as covering a connection that is down.

#### Apply to a derived backend

- If you match the ioredis error `Stream isn't writeable and enableOfflineQueue options is false` on a call, match `CONNECTION_TIMEOUT` instead; `details.reason` is `'offline'` and the original error is its `cause`.
- If a `getMetrics`, `getJob`, `getJobs`, scheduler, pause, resume or clean call relied on waiting out an outage on a queue's first use, it now rejects with `CONNECTION_TIMEOUT` after `enqueueTimeoutMs`; raise the option to wait longer.
- If you replace `ConnectionResolver` with your own implementation, add `awaitReady(): Promise<void>`: `QueueService` calls it before the first call on each queue name.
- If you parse the shutdown log lines, the wording changed: `forcing close` is gone and the summary reads `N worker(s) stopped without draining`.

---

## [1.2.14] — 2026-11-14

Several defaults change in this release, so read the Apply note below. A boot that succeeds, an
enqueue that Redis answers and a job that completes behave as before.

### Fixed

- **A failed Mode B startup no longer leaves a client reconnecting.** When Redis was not ready in
  time the library rejected the boot but kept the `ioredis` client it had opened, which kept
  reconnecting and held the process open. The
  client is now closed on every startup failure.
- **`connectionReadyTimeoutMs` is a budget, not a first-error limit.** The first connection error
  used to reject the boot at once with the raw `ioredis` error, so a
  Redis restarting during a deploy failed the application. Errors while the client is
  reconnecting are now waited through until the budget ends; the boot then rejects with
  `queue.connection_timeout` whose `details` carry `timeoutMs` and `lastErrorCode` (for example
  `ECONNREFUSED`), never the message, which can name the host. A refused credential
  (`WRONGPASS`, `NOAUTH`) or a client that stopped reconnecting rejects at once with
  `queue.connection_invalid`. Code that matched the raw `ioredis` error of a failed boot should
  match the `QueueException` code instead.

### Changed

- **A producer call can no longer hang on a Redis that does not answer.** On the connection the
  library opens, every command now carries a 5 s deadline (`commandTimeoutMs`, or the ioredis
  `commandTimeout` you set), and `enqueue` and `enqueueBulk` reject with `CONNECTION_TIMEOUT` after
  `enqueueTimeoutMs` (10 s) in either connection mode. A command that hits the connection's deadline
  is reported the same way, as `CONNECTION_TIMEOUT` with `details.operation` and `timeoutMs` and the
  original error as `cause`.
- **The owned connection no longer buffers commands during an outage.** Its offline queue is off, so
  a call made while Redis is down fails at once instead of waiting in memory. Set `options.enableOfflineQueue: true` to keep the old
  behaviour. Worker and QueueEvents connections keep their offline queue and have no command deadline.
- **A shared client with `maxRetriesPerRequest: null` is reported at boot.** Calls other than `enqueue` and
  `enqueueBulk` then wait for as long as an outage lasts; the library warns and does not refuse.
- **Shutdown is bounded by one budget, not one per worker.** Workers are closed in parallel and the
  queue-events and connection steps share what is left of `drainTimeoutMs`; a connection that has not
  quit by then is disconnected. With several stuck workers the previous sequence took the budget once
  for each.
- **`unregister` releases the connection even when the worker's `close()` throws.** It then rethrows
  that error; the registry entry is dropped and the socket closed either way.
- **`jobTimeoutMs` bounds a handler that never settles.** It is a new worker option with no default,
  a whole number of milliseconds from 1 to 2 147 483 647, as are `commandTimeoutMs` and `enqueueTimeoutMs`.
  When it passes, the job fails with a `queue.job_timeout` error, retries under its `attempts` and
  `backoff`, and its concurrency slot is free again. Handlers receive an `AbortSignal` as a second
  argument, which aborts at that moment or when BullMQ cancels the job (`worker.cancelJob()`,
  `worker.cancelAllJobs()`); closing the worker does not abort it. Before, a hung handler held its
  slot for good and the rest of the queue waited.
- **Retries are spread by default.** The default backoff now carries 50% jitter: a retry waits between
  half of its exponential delay and the whole of it, so jobs that failed together no longer retry in
  the same instant after an outage. A `backoff` you set yourself is used as given.
- **`getJobs` reads a bounded window.** At most 1 000 jobs per call, with integer bounds and
  `0 <= start <= end`; an `end` of `-1`, which BullMQ reads as the whole list, is refused with
  `INVALID_OPTIONS`.

### Documentation

- **Queue names are documented as keys, not user input**, because each distinct name keeps a queue and
  its Redis resources for the life of the process.
- **The `prefix` option's JSDoc says it is a namespace, not an access control**.
- **A timed-out `enqueue` may still have been added**, and the README says to pass a deterministic
  `jobId` for anything that must not run twice.
- **The README no longer says a Redis outage fails fast regardless of configuration.** It now states
  what bounds a producer call and when the bound does not apply.

#### Apply to a derived backend

- If you matched ioredis's `Command timed out` error on a producer or inspection call, match
  `CONNECTION_TIMEOUT` instead; the original error is its `cause`.
- If you rely on an `enqueue` waiting out a Redis outage, it now rejects with `CONNECTION_TIMEOUT`
  after `enqueueTimeoutMs` (the add may still complete in Redis afterwards, so retry with a stable
  `jobId` or `deduplication`); raise the option to keep waiting longer.
- If you assert exact retry delays, expect them between 50% and 100% of the computed value; set
  `defaultJobOptions.backoff` without `jitter` to keep exact delays.
- If you call `getJobs` with an `end` of `-1` or a window over 1 000 jobs, those calls now throw
  `INVALID_OPTIONS`. Page through the list with several calls of at most 1 000 jobs, for example
  `getJobs(queue, status, start, start + 499)` in a loop until a page comes back short; the README
  has the loop.
- Nothing changes until you set `jobTimeoutMs`. If you do, a handler that runs longer than it is
  failed and retried while its own promise keeps running unless it honours the `AbortSignal`, so keep
  handlers idempotent. If you wrap `ProgrammaticWorkerConfig.handler`, accept the new optional second
  parameter.
- If you relied on shutdown taking up to one `drainTimeoutMs` per stuck worker, it now takes at most
  one in total; raise `drainTimeoutMs` if jobs need longer.
- If your Mode B code calls a `QueueService` method during a Redis outage and expected it to wait for
  the reconnect, it now rejects at once, since the owned connection has no offline queue; set
  `connection.options.enableOfflineQueue: true` to restore that.
- A command that takes longer than 5 s on the owned connection (a very large `getJobs` range, for
  example) now rejects; raise `commandTimeoutMs`.

---

## [1.2.13] — 2026-11-12

No action required. Measured with `diff -r` of the unpacked 1.2.12 tarball against a fresh
`npm pack`, the files that differ are `README.md`, `CHANGELOG.md` and the `version` field of
`package.json`; `dist/` is byte-identical, so the public API, the declaration files and the peer
ranges are those of 1.2.12.

### Documentation

- **The bundle budgets are no longer misquoted.** The Testing section gave "server ≤ 18 KiB brotli,
  shared ≤ 2 500 B"; the gate sets 9 200 B and 440 B. The README now points at `pnpm size` instead of
  restating the numbers.
- **The tech stack names the real end-to-end dependency.** It listed `@testcontainers/redis`, which
  is not a dependency; the suite uses `testcontainers`.
- **The Quick Start no longer implies `isGlobal: true` is needed.** It is the default, so the option is
  gone from the snippet and the step says `QueueService` is injectable without it.
- **The connection-release claim covers only what the library opens.** In Mode A the shared client is
  yours and the library never closes it.
- **Mode A, Mode B and the connection budget are one Connections section**, the deduplication examples
  are one block, and the msgpackr entry is a short paragraph. API Reference and the error catalog now
  follow Testing, the tech stack is a badge row, and the Quick Start is numbered.
- **Removed what a reader of the package does not need:** a note about an internal test fixture, a
  history line about a BullMQ state, the pnpm 10 versus 11 narration, and the pointers to the technical
  specification.

---

## [1.2.12] — 2026-11-09

No action required. The public API, the declaration files and the peer ranges are unchanged
(`check-api-surface` reports no difference against 1.2.11); the runtime bundles (`index.mjs`,
`index.cjs`) differ in code, measured with `diff -r` of a fresh build against the unpacked 1.2.11
tarball. The package also ships a corrected README.

### Fixed

- **An outage on a connection the library opens no longer prints `[ioredis] Unhandled error event`
  to stderr.** In Mode B the owned connection listened for `error` only while it waited for
  `ready`, so until BullMQ built something on it (BullMQ adds its own listener to a client it is
  handed) a later outage reached ioredis with no listener, and ioredis wrote one line per
  reconnect attempt to raw stderr, outside the structured logger. The owned connection now keeps a
  listener for its whole life that logs through the module's logger. The same holds for the
  duplicate opened for each `QueueEvents` (BullMQ listens on its own copy, not on this one) and for
  the probe the Mode A check duplicates. Every error is logged as it arrives, with no throttling.
  A client you pass in Mode A is yours and the library adds no listener to it.

### Documentation

- **The README's Mode A example now compiles and runs.** It imported `CACHE_REDIS_CLIENT` from
  `@bymax-one/nest-cache`, a name that package does not export. The example now injects
  `ConnectionManager` and passes `cache.getClient()`, and says that `getClient()` is typed
  `Redis | Cluster` while Mode A takes a standalone `Redis`.

---

## [1.2.11] — 2026-11-06

Action required only if you extend or replace `QueueLifecycle`, or rely on the order in which the
library closes its resources: the producer side now closes after the HTTP server stops, see the Apply
note. Healthy use is unchanged. The public API and the peer ranges are unchanged; the declaration
files differ because `QueueLifecycle` now also implements `OnApplicationShutdown` (and in JSDoc).
Measured with `diff -r` of a fresh build against the unpacked 1.2.10 tarball, the runtime bundles
(`index.mjs`, `index.cjs`) differ in code.

### Fixed

- **A request still being served when the application closed could not enqueue.** NestJS runs every
  `onModuleDestroy` hook before it stops the HTTP server, and `QueueLifecycle` closed the flow
  producer, the cached queues and the library-owned Redis connection in that hook. A request that
  enqueued in the window between the two (a request in flight during `app.close()`, or a
  `SIGTERM` with shutdown hooks enabled) failed with `Connection is closed.` in Mode B. Those three
  resources are now released in `onApplicationShutdown`, which NestJS runs after the server has
  stopped. Consumption still stops first: workers drain within `shutdown.drainTimeoutMs`, then
  queue-events and the connections opened for workers and queue-events close, all in
  `onModuleDestroy`. `shutdown.drainOnShutdown` now runs in `onApplicationShutdown` too, right before
  the queues close, so a job enqueued late is drained with the rest. The log line `Queue shutdown
complete in Nms (forced N worker(s))` is now written once, at the end, and its time covers both
  hooks. In Mode A the consumer's client is untouched, as before.

### Changed

- **The shipped bundles no longer carry comments.** `dist/server/index.mjs` and `index.cjs` are
  smaller; the declaration files keep their JSDoc, and the comment removal does not change the
  runtime behaviour of the bundles.

### Documentation

- **The README describes the two shutdown hooks** and when each resource closes.

#### Apply to a derived backend

- If you subclass or wrap `QueueLifecycle`, or call `onModuleDestroy()` yourself to tear the library
  down in a test, also call `onApplicationShutdown()` afterwards: the flow producer, the cached
  queues and the library-owned connection are no longer closed by `onModuleDestroy()`. Nest calls
  both when the application closes.
- If you enqueue from a hook that runs after the library's `onModuleDestroy` (for example your own
  `beforeApplicationShutdown`), the enqueue now succeeds instead of failing with
  `Connection is closed.`; if you worked around that failure, the workaround can go.

---

## [1.2.10] — 2026-11-01

Action required only if code relies on the status of a failed schedule: `upsertJobScheduler` no
longer reports every failure as `INVALID_REPEAT_OPTIONS` (400), see the Apply note. Healthy use is
unchanged. The public API, the types (the declaration files differ only in JSDoc comments) and the
peer ranges are unchanged. Measured with `diff -r` of a fresh build against the unpacked 1.2.9 tarball,
the runtime bundles (`index.mjs`, `index.cjs`) differ in code.

### Fixed

- **A failed schedule write was reported as an invalid cron.** `upsertJobScheduler` turned every
  error without a string `code` into `INVALID_REPEAT_OPTIONS` (400, "pattern must be a valid cron
  expression"). A Redis reply error carries no `code`, so a replica refusing the write (`READONLY`),
  an out-of-memory server (`OOM`) or a missing login (`NOAUTH`) was reported as the caller's mistake,
  and the caller was told not to retry. The pattern is now checked first with BullMQ's own repeat
  strategy, a pure function with no Redis call, and only a pattern it refuses is
  `INVALID_REPEAT_OPTIONS`; every failure of the write itself reaches the caller as it is. A
  consumer-supplied `settings.repeatStrategy` replaces the parser, so the pattern is not checked.
  A malformed pattern on a schedule whose iteration `limit` is already reached is now rejected as
  well; BullMQ's own upsert returns before parsing such a schedule and silently accepts it.
- **A failing `@OnWorkerEvent` or `@OnQueueEvent` handler could end the process.** The listener was
  bound straight onto the emitter, which neither awaits it nor catches a throw: an async handler
  that rejected became an unhandled rejection, which ends a Node process by default, and a
  synchronous throw was re-emitted as `error`. The failure is now logged with the handler's name
  and the code `queue.event_handler_failed`, and the process carries on.
- **`drainOnShutdown` failed silently.** A queue whose drain failed kept its waiting jobs with no
  trace in the log; it now logs a warning naming the queue and the cause.
- **A worker whose close failed was logged as a drain timeout.** Any rejection of the graceful
  close was reported as "exceeded the drain budget"; a real error, such as a lost connection, now
  has its own message with the cause. The worker is force-closed either way.

### Documentation

- **A duplicate does not add a job.** The README and the JSDoc of `enqueue`, `enqueueBulk` and the
  flow methods now say that when a custom `jobId` already exists, or a `deduplication` rule keeps
  the job already there, BullMQ answers with the id of the existing job together with the data of
  this call, so the returned object does not describe what is stored; `getJob` returns it.
- **The scheduler and event-handler behaviour above is described in the README.**
- **Correction to 1.2.9.** On 1.2.8 only the `FlowProducer` listener could end the process; on
  `Queue`, `Worker` and `QueueEvents` BullMQ's wrapper re-emitted the `TypeError` and the error was
  reported with a misleading log line. 1.2.9 fixes both.

#### Apply to a derived backend

- If you branch on `INVALID_REPEAT_OPTIONS` to detect any failure of `upsertJobScheduler`, change
  it: a valid pattern whose write fails now throws the original error (a Redis reply error, a
  connection error), not a 400 `QueueException`. An unparseable pattern is still
  `INVALID_REPEAT_OPTIONS`, now thrown before Redis is asked.
- A listener that fails is now logged instead of ending the process. If something relied on the
  crash to stop a faulty deploy, watch for the log code `queue.event_handler_failed`.

---

## [1.2.9] — 2026-11-01

No action required: behaviour for an `Error` with a string `message` is unchanged, and the public API, the types
(`index.d.ts` and `index.d.cts` are identical) and the peer ranges are unchanged. Measured with
`diff -r` of a fresh build against the unpacked 1.2.8 tarball, only the two runtime bundles
(`index.mjs`, `index.cjs`) differ.

### Fixed

- **The fallback `error` listener no longer throws on an emission that is not an `Error`.** The
  listener the library attaches to every `Queue`, `Worker` and `QueueEvents`, and to the `FlowProducer` when flows are enabled, read
  `err.message` directly, so `emit('error', undefined)` or `emit('error', null)` threw a `TypeError`
  out of the listener, and out of `emit` to its caller, which can end the process. It now logs
  whatever value arrived, falling back to a fixed phrase for one it cannot print.
- **A rejected `enqueueBulk` with a non-`Error` reason still produces `BULK_ENQUEUE_FAILED`.**
  The cause was read with `(err as Error).message`, which threw a `TypeError` for a `null` or
  `undefined` rejection, replacing the typed exception; it now carries a string cause for any
  rejected value.

---

## [1.2.8] — 2026-11-01

No action required: behaviour, the public API, the types and the peer ranges are unchanged.
Measured with `diff -r` of a fresh build against the unpacked 1.2.7 tarball, `dist/` is identical;
the package otherwise changes in `README.md`, this file and the version in `package.json`.

### Documentation

- **The README now states how many Redis connections the library holds.** A new "Redis connections"
  section gives the budget measured against Redis 8: 1 for the module in Mode B and none of its own
  in Mode A, 2 per worker, 2 per queue observed with `@OnQueueEvent`, and none for producers and
  flows, all released on close. It carries a worked example (20 workers and 5 observed queues hold
  51 connections in Mode B) and a note on connection quotas of managed Redis plans.
- **The Mode B description of the connections was wrong.** It said the library opens one connection
  per worker and per observed queue; each of those holds two, a blocking connection and a command
  connection.

---

## [1.2.7] — 2026-10-31

Action required if your `connection.url` can be empty or malformed: an invalid or empty
`connection.url` now fails the boot with `INVALID_OPTIONS`; before 1.2.7 it silently connected to
`localhost:6379`. A valid `url` needs no change. The public API, the types (`index.d.ts` and
`index.d.cts` are identical) and the peer ranges are unchanged. Measured with `diff -r` of a fresh
build against the unpacked 1.2.6 tarball, only the two runtime bundles (`index.mjs`, `index.cjs`)
differ.

### Fixed

- **`connection.url` is now validated.** `forRoot` refuses a `url` that is not a non-empty string
  with `INVALID_OPTIONS` ("connection.url must be a non-empty string"). Before, `ioredis` read an
  absent, empty, whitespace-only, `null` or object `url` as no url at all and connected to
  `localhost:6379`, and a number as a port, so a missing `REDIS_URL` surfaced as a connection to the
  wrong server instead of an error. A string `ioredis` cannot parse (`not a url`, `redis://h:abc`)
  is refused the same way ("connection.url is not a valid Redis URL"), where it used to throw a raw
  `Invalid URL` from the client constructor. Unix socket paths, `host:port` and `redis://` /
  `rediss://` URLs, with or without `options`, are unaffected.
- **A worker that fails to start no longer hides the failure behind a second error.** The
  `WORKER_REGISTRATION_FAILED` details were built with `String(cause)`, which throws a `TypeError`
  for a null-prototype value; the cause is now described by a helper that cannot throw, so the
  registration failure reaches the caller as the typed exception.

---

## [1.2.6] — 2026-10-31

No action required: behaviour, the public API, the types and the peer ranges are unchanged.
Measured with `diff -r` of a fresh build against the unpacked 1.2.5 tarball, `dist/` is identical;
the package otherwise changes in `README.md`, this file and the version in `package.json`.

### Documentation

- **The README Quick Start now shows where `EmailService` and the processor are registered.** The
  `AppModule` snippet imports an `EmailModule` that lists both as providers, so a reader who copies
  the snippets in order ends with a module graph that resolves, instead of a service no module provides
  and a processor module the root never imports.

### Tests

- **The README Quick Start now runs.** A spec boots a Nest application context from the module
  options, the `QueueService` enqueue and the `@Processor` / `@Process` handler copied from the
  README (handler body aside), with BullMQ and ioredis replaced by in-memory doubles, and asserts
  the job the service enqueues is the job the decorated handler receives. The snippet gate only
  compiles the README; this executes it, so a wrong argument shape or an unresolved dependency fails
  a test.

---

## [1.2.5] — 2026-10-31

No action required: behaviour, the public API, the types and the peer ranges are unchanged.
Measured with `diff -r` of a fresh build against the unpacked 1.2.4 tarball, `dist/` differs in
one comment line only, the description of the `drainOnShutdown` step, which sits in the bundles
(`index.mjs`, `index.cjs`) and in the declarations (`index.d.ts`, `index.d.cts`); the package
otherwise changes in `README.md`, this file and the version in `package.json`.

### Documentation

- **Several statements in `README.md` described behaviour the code does not have.** The prose and the
  tables were checked against the source, which the snippet gate does not do:
  - `shutdown.drainOnShutdown` was described as waiting for the queue to drain. It calls `drain()`
    on every cached queue after the workers close, which removes the waiting jobs, so it is for
    development and tests only.
  - `@OnQueueEvent` was said to need `queueEvents: { enabled: true }`. No such option exists; the
    library opens the `QueueEvents` connection when it discovers the first listener.
  - Graceful Shutdown named `onApplicationShutdown`; `QueueLifecycle` runs from `onModuleDestroy`.
  - The Troubleshooting entry for `CONNECTION_REQUIRES_NULL_RETRIES` told Mode A users to pass a
    client built with `maxRetriesPerRequest: null`. Worker connections are `duplicate()` calls that
    force it, so a stock ioredis client never triggers the error; the entry now says so.
  - The stuck-jobs entry pointed `lockDuration` at `workerOptions` (the `options` of `@Processor`
    and `register` are what a consumer sets) and at a `maxStalledCount` setting the library does not
    expose.
  - The Testing section and the badge quoted a mutation score of 99.68% against `break 95`; the
    suite is held at 100.00% against `break 100`. The shared bundle budget is 2 500 B, not 2.5 KiB, and the gate
    chain now includes `pnpm check:published`.
  - `QueueException.details` was described by four keys; it carries more, always scalar. The
    `cleanQueue` row named its second parameter `graceMs`, which is `gracePeriodMs`.

- A warning callout under the Configuration table now says plainly that `shutdown.drainOnShutdown`
  deletes the waiting jobs of every queue the process created and must not be enabled
  in production; the table cell alone was easy to miss.

- **Two README examples did not compile against the published types.** The OpenTelemetry example
  built `new BullMQOtel('my-service', tracer)`, the `bullmq-otel` 1.x signature; the `^2` peer takes
  an options object, so it is now `new BullMQOtel({ tracerName: 'my-service' })`. The
  `WorkerRegistry.register` example passed `processor:`; the property is `handler`. Two fragments
  also used `path` and `Module` without importing them.

- **Further README statements were wrong, and the exports nothing described are now listed.** The
  Configuration table said that injecting `FlowService` or `MetricsService` while disabled throws;
  both are always provided and every method throws `FLOW_DISABLED` or `METRICS_DISABLED`, except
  `FlowService.close()`, which is a no-op while flows are disabled. The
  `@OnQueueEvent` example declared `(jobId, returnValue)`, but the handler receives one serialized
  payload object (`completed` carries `{ jobId, returnvalue, prev? }`), so the example and the prose
  above it now say so. An "Other exports" table now covers the exports the README never named.

### Tests

- `pnpm check:published` now fails on a wrong method, option or field anywhere in the README.
  It reads syntactic and semantic diagnostics together, compiles every snippet, not only those
  that import the package, types the names the prose introduces in
  `scripts/readme-prelude.d.ts`, resolves a relative import to the snippet that exports it and
  fails one that no snippet satisfies. The prelude is compiled as a `.ts` file, so a type in it that
  stops resolving is an error instead of `any`, and no syntax error is tolerated: a snippet that
  shortens an example with a bare `...` fails and is written out in full.
- The Mode A null-retries probe is exercised with real ioredis clients: a stock client with finite
  retries is accepted, a client whose `duplicate()` ignores the override is refused with
  `CONNECTION_REQUIRES_NULL_RETRIES`, the probe is closed in both cases, and BullMQ itself refuses
  a Worker on the connection the probe rejected.
- A spec fails when a name exported from `src/server/index.ts` or `src/shared/index.ts` is not
  named in the README, so an export nobody documented cannot ship unnoticed again.
- The README's option-defaults table and error-code catalog are now parsed and compared with
  `applyDefaults`, `DEFAULT_JOB_OPTIONS` and `QUEUE_ERROR_CODES`, so a default or a code that drifts
  fails the suite instead of reaching the npm page.

---

## [1.2.4] — 2026-10-30

No action required: behaviour, the public API, the types and the peer ranges are unchanged.

The status codes a `QueueException` carries are the same as in 1.2.3, but the bundle under `dist/`
is not byte-identical, and the differences are listed below so a reader does not have to take
"no change" on trust.

### Changed

- `QueueException` is now thrown with the named `HttpStatus` members (`BAD_REQUEST`,
  `INTERNAL_SERVER_ERROR`, `SERVICE_UNAVAILABLE`) instead of the numbers 400, 500 and 503, at every
  call site. The values are the same; the change satisfies `no-unsafe-enum-assignment`. Against a
  fresh build of 1.2.3, the CommonJS bundle is identical once those members are replaced by their
  numeric values, the ES module bundle differs only in the order of its `@nestjs/common` imports and
  in line wrapping, and the type declarations differ in one JSDoc line (`FlowService`, which now
  names `HttpStatus.SERVICE_UNAVAILABLE`).

### Security

Not shipped:

- Dependency resolution of the tooling the repository builds and tests with was raised to patched
  versions: `fastify`, `undici`, `fast-uri`, `js-yaml`, `brace-expansion`, `qs`, `zod`,
  `handlebars`, `@grpc/grpc-js` and `@nestjs/platform-fastify`. None of these ships in the package,
  which still declares `"dependencies": {}`; they reach it only through development and example-app
  tooling.
- `osv-scanner.toml` ignores `GHSA-gcqx-w48m-w2h4` (`deepmerge` 4.3.1, no patched release) until
  2027-01-27. The package is reached only through `jest-config`, a development dependency.

### Documentation

- The README supply-chain wording now says that third-party GitHub Actions are pinned to a commit SHA,
  which is what the workflows do; the organisation's own reusable workflows follow a version tag.

### Internal

Not shipped:

- Tests kill the four mutants that survived the full mutation run, and the one equivalent mutant is
  disabled in place with the reason beside it. The mutation score is 100%.
- The README snippet check (`scripts/check-published-surface.mjs`) decides whether a snippet
  declares a receiver from the parsed snippet rather than from its text, so decorated constructor
  parameters, object-literal keys and JSX are classified correctly.
- Development and GitHub Actions dependencies were updated (Stryker, Jest, ts-jest, Prettier,
  typescript-eslint, testcontainers, NestJS 11.2.x, and the CodeQL, pnpm, harden-runner, TruffleHog
  and setup-node actions).
- The shared review-rules block in `AGENTS.md` was synchronised with its canonical copy.
- `SECURITY.md`, `CONTRIBUTING.md`, `CLAUDE.md`, `AGENTS.md` and the mutation-testing documents were
  brought in line with the current configuration.

---

## [1.2.3] — 2026-09-05

**Nothing that runs in this package changed.** A fresh build of the release commit was packed and
compared against the published 1.2.2 tarball: `dist/` is identical file for file, and `package.json`
differs only in the version string. The remaining difference is this CHANGELOG entry, which ships
because `CHANGELOG.md` does.

It exists because the estate releases on a cadence, so a library whose artifact is unchanged
publishes anyway and says so rather than implying a benefit it does not deliver. **There is no
reason to upgrade from 1.2.2**, and a consumer on `^1.2.0` gains nothing by resolving to it.

### Internal

Not shipped — `files` is `dist`, `LICENSE`, `README.md`, `CHANGELOG.md`, and the only file touched
since 1.2.2 is `AGENTS.md`:

- The shared review-rules block was synchronised with its canonical copy, bringing in an invariant
  for keys built from more than one field — the generalised form of the deduplication defect this
  package corrected in 1.2.2.
- Two repository-specific review rules were corrected: one rested its case on a defect that had
  since been fixed, so the claim had become false; the other required an authorship finding to
  quote a resolvable commit id, a criterion the shared block superseded by placing author and
  committer identity out of scope entirely.

## [1.2.2] — 2026-09-04

**1.2.1 was tagged but never published**, so this release carries its documentation fix as well
as the one below. `dist/` changes here for the first time since 1.2.0 — JSDoc reaches the emitted
`.d.ts`, so a doc-block correction is a change to the published types.

### Fixed

- **The `enqueue` deduplication example asserted a safety property it did not provide.** It showed
  `` `${tenantId}:reindex:${term}` `` and stated that "one tenant's term cannot suppress another's".
  Two variable fields joined by a delimiter either may contain do not produce a unique key: with
  `` `${tenantId}:${term}` ``, the pairs `('a', 'b:c')` and `('a:b', 'c')` both yield `a:b:c`. The
  guidance now percent-encodes every variable field, and the claim states what the construction
  delivers. This is documentation a consumer copies into their own key-building code, which is why
  the shape mattered more than whether `:reindex:` in particular was reachable.
- Carried from 1.2.1: **the `MetricsService` example in `README.md` called two methods that do not
  exist**, `getMetrics(name)` and `getAll([names])`, where the service exposes `get(name)` and a
  no-argument `getAll()`.

### Internal

Not shipped, listed because the tag covers them: bullmq raised from 6.0.10 to 6.3.4 in the
workspace override; `fast-uri`, `qs` and `fastify` floors raised past published advisories; the
README-snippet gate now type-checks through receivers; `AGENTS.md` and its sync workflow added.

## [1.2.1] — 2026-08-30

Documentation only. `dist/` is byte-identical to `1.2.0`; the published tarball was unpacked and
diffed against a fresh build to confirm it rather than assert it. The release exists because
`README.md` ships inside the package, so a fix that stays on `main` leaves the npm page — where
the example is actually read — still wrong.

### Fixed

- **The `MetricsService` example in `README.md` called two methods that do not exist.** It showed
  `getMetrics(name)` and `getAll([names])`; the service exposes `get(name)` and a no-argument
  `getAll()` returning `readonly QueueMetrics[]` for every queue currently cached by
  `QueueService`. Code copied from that example failed to compile, and the wrong `getAll` signature
  also implied a per-call queue filter the API does not offer. Every other call in the README was
  checked against the source in the same pass and is correct.

## [1.2.0] — 2026-08-10

**Breaking, shipped as a minor by choice.** The peer ranges move to the next major of each
Redis/BullMQ package and the `'paused'` job state is removed from the public status surface —
changes that would normally warrant a major. They ship under a minor because the package has no
downstream consumer yet; every breaking detail is called out below so a first adopter sees it.

### Changed

- **Peer dependencies migrated to the next major:** `bullmq` `^5` → `^6`, `bullmq-otel` `^1` →
  `^2`, and `ioredis` `^5` → `^6`. A consumer must upgrade all three together. `ioredis` 6 keeps
  `'legacy'` reply mapping by default, so BullMQ's reply-shape assumptions are unaffected; it does
  require Node.js ≥ 20, already covered by this package's `engines`.

### Removed

- **`'paused'` is no longer a job status.** BullMQ 6 dropped `'paused'` from its job-state set —
  jobs on a paused queue now live in `'wait'`. It is therefore removed from the `JobStatus` union,
  from the `JOB_STATUS` constant (`JOB_STATUS.PAUSED` no longer exists), and from the
  `getMetrics().counts` shape, which now reports the five remaining statuses (`waiting`, `active`,
  `completed`, `failed`, `delayed`). The queue-lifecycle `'paused'`/`'resumed'` **events**
  (`@OnQueueEvent`) and the `pauseQueue`/`resumeQueue` methods are unchanged — those describe the
  queue, not a job.

### Internal

- Dev-tooling bumps: `eslint` `^10`, `typescript` `^6`, `@types/node` `^26`, plus `@eslint/js`
  `^10`. These do not ship and do not change `dist/`. The package's `engines` stays at Node ≥ 24.
- Mutation gate tightened: Stryker `break`/`high` raised from 95/99 → **100** (the run is at 100%,
  0 survivors).

## [1.0.11] — 2026-08-10

**Documentation only.** The shipped declaration comments change (`dts` preserves them); no runtime
code changed.

### Fixed

- The deduplication example — in the `QueueService` JSDoc and in
  `docs/technical_specification.md` — now scopes the dedup `id` by tenant
  (`` `${tenantId}:reindex:${term}` ``). The `id` is a shared key across the queue, so a
  multi-tenant producer keying on the value alone lets one tenant's enqueue suppress another
  tenant's job for the same value; the example previously demonstrated exactly that.

## [1.0.10] — 2026-08-06

**Documentation and tooling only.** `dist/` is byte-identical to `1.0.9`; no source file
changed.

### Fixed

- The quality bullet claimed "no suppression comments" while the source carries five
  `// Stryker disable` comments. The claim was about type suppressions and read as false to
  anyone who grepped for it; it now says what is true — no `@ts-ignore` and no
  `eslint-disable`.

### Security

- **The OSV scan was passing because it had nothing to read.** The workflow ran
  `osv-scanner` with no `actions/checkout` step, so it walked an empty workspace and
  reported "No package sources found" and "No lockfiles found" before exiting 0. A green
  check meant the scanner found no files, which is indistinguishable from finding no
  vulnerabilities. With the checkout in place it scans the lockfile, which is how the next
  item was found.
- **`js-yaml` is patched to the fixed release** (GHSA-5p4m-2wfm-xmqj, CVSS 7.5). The
  override floors here already scoped it per major but admitted `3.15.0` and `4.3.0`, both
  covered by the advisory; they are raised to `^3.15.1` and `^4.3.1`. It reaches this repo
  only through `jest` -> `babel-plugin-istanbul` -> `@istanbuljs/load-nyc-config`, and
  `dependencies` is empty, so nothing here ships it and no consumer was exposed. `dist/` is
  unaffected.

### Added

- `check:mutants` gate (`scripts/check-mutation-directives.mjs`) — validates every
  `// Stryker` comment against the grammar Stryker's own parser accepts, rejecting a reason
  written after `--` instead of a colon (silently dropped, and the report then shows
  `Ignored using a comment`), a reason wrapped onto a second comment line (the report keeps
  only the first fragment), and a mutator name Stryker does not know, which matches nothing
  and so silences nothing. Wired into CI and `prepublishOnly`.
- `docs/mutation_testing_plan.md` carries the suppression policy now shared, word for word,
  across the `@bymax-one/nest-*` libraries.

## [1.0.9] — 2026-08-06

**Published-artifact change, not a behavioural one.** `dist/` differs from `1.0.8` — this
bundler preserves comments and the source gained mutation-suppression notes — but no runtime
path changed. Measured by building both revisions and diffing the output.

### Documentation

- The mutation badge and README said **99.06%**; the measured score is **99.68%**.

### Tests

- The withheld Redis connection now has the shape of its guarantee asserted: that the property is
  non-enumerable, that redefining it throws, and that the URL's password stays out of both
  `JSON.stringify` and `inspect({ showHidden: true })`.

## [1.0.8] — 2026-08-04

**Runtime change.** `dist/` differs from `1.0.7`.

### Security

- The Redis credentials are no longer disclosed when a service that holds them is
  serialized. `connection` moves from a plain field on the resolved options to a
  non-enumerable accessor, and `ConnectionResolver` keeps the ioredis client and the
  consumer's module options in ECMAScript private fields, as do the maps holding the
  `Queue`, `Worker` and `QueueEvents` instances. Those objects were all reachable by
  walking a service: a `url` carries the password inline, and an ioredis instance carries
  `options.password` as a plain field, so `JSON.stringify`, object spread and
  `util.inspect` on `QueueService` emitted the password in plaintext — which is what a
  structured logger does when it renders a provider it was handed, and what an error
  reporter does when it captures the scope of a throw.

Reading on purpose is unchanged: `options.connection` resolves as before, and no public
type or export changed.

## [1.0.7] — 2026-08-04

**Runtime change.** `dist/` differs from `1.0.6`: the four decorators no longer carry
a `reflect-metadata` side-effect import, so the built bundle no longer references the
package at all.

### Fixed

- **The application owns the `reflect-metadata` polyfill.** `@Processor`, `@Process`,
  `@OnWorkerEvent` and `@OnQueueEvent` each imported it for its side effect. None of
  the other eight `@bymax-one` libraries does — the polyfill is global state the
  application initialises once in `main.ts`, and NestJS pulls it in regardless:
  importing `@nestjs/common` alone takes `Reflect.defineMetadata` from `undefined` to
  `function`. Nothing here needed to load it.

  Carrying it also contradicted this package's own `"sideEffects": false`, which
  asserts that no module has a side effect while importing something whose entire
  purpose is one.

  The cost was measurable in a consumer's bundle: with the import present, esbuild
  inlines the polyfill, taking a minimal bundle from **53 kB to 95 kB** even when the
  application had already loaded it.

  Nothing changes for a correctly wired application. The decorators are reachable
  only through the `.` subpath, whose bundle imports `@nestjs/common` on its first
  line — so the polyfill is present before any decorator body runs, which the tests
  and a real consumer both confirm.

### Changed

- **The Quick Start shows the `main.ts` entry point**, with `import 'reflect-metadata'`
  as its first line, and the peer matrix states plainly that the polyfill belongs to
  the application. Previously the README named `reflect-metadata` only as a peer, which
  was survivable while the library loaded it and is not now.

---

## [1.0.6] — 2026-08-02

Metadata only. `dist/` is byte-identical to `1.0.5` — verified by diffing a fresh
build against the published tarball — so there is no runtime change.

### Fixed

- **The npm package page showed no documentation.** `1.0.5` reached the registry
  with an empty `readme` field, so the page rendered nothing, even though
  `README.md` was in the tarball all along. Publishing goes through the npm CLI
  now instead of `pnpm publish`, and this release is what carries the README to
  the registry.

  The cause is measurable: across the five published `@bymax-one/*` libraries,
  every package released under pnpm 11 landed with an empty `readme` and no
  `_npmVersion`, while every one released under pnpm 10 — which delegated to the
  npm CLI — carries both. `nest-realtime@1.0.1` confirmed it, restoring both
  fields in a single release by switching the command.

---

## [1.0.5] — 2026-08-01

Documentation only. `dist/` is byte-identical to `1.0.4` — verified by diffing a
fresh build against the published tarball — so there is no runtime change.

### Fixed

- **The README's configuration examples did not compile in a strict project.**
  Eight snippets passed `process.env.REDIS_URL` where a `string` is required:

  ```
  TS2322: Type 'string | undefined' is not assignable to type 'string'.
  ```

  `process.env.X` is `string | undefined` under `strict`, so anyone copying the
  Quick Start into a strict TypeScript project — the configuration this library
  itself uses and recommends — got a type error out of the box. Now shown with a
  fallback, which is what the code has to do anyway:

  ```ts
  connection: {
    url: process.env.REDIS_URL ?? 'redis://localhost:6379'
  }
  ```

  Found by `pnpm check:published`, added in the same release, which compiles the
  README's own snippets against the built package. Nobody had reported it, and
  nothing before this would have.

### Added

- **`pnpm check:published`** — a gate that verifies the published surface matches
  the documentation, before a tag rather than after it. It scaffolds a throwaway
  consumer, symlinks the package into its own `node_modules` so resolution runs
  through the `exports` map into `dist/`, and then checks that the README's links
  resolve, that its TypeScript snippets and the type tests compile against the
  built package, and that every `v*.*.*` tag has a `## [x.y.z]` CHANGELOG section.

  Each of those exists because its absence let a defect reach npm: the 404 link
  corrected in `1.0.3`, the exported type that rejected the README's own snippet
  corrected in `1.0.4`, and a deleted heading that would have turned release notes
  into the generic fallback.

  It runs in CI, in `release.yml`, and inside `prepublishOnly` — the last one
  because the first publish of a package is manual by design, which is precisely
  the path that bypasses the tag workflow.

---

## [1.0.4] — 2026-08-01

### Fixed

- **`BymaxQueueModuleAsyncOptions.useFactory` rejected the factory this library
  documents.** It was declared `(...args: unknown[]) => …`, and a parameter typed
  `unknown` accepts no narrower parameter under `strictFunctionTypes`. So the
  shape shown in the README and in `BymaxQueueModule`'s own `@example`:

  ```ts
  useFactory: (client: Redis) => ({ connection: { client } })
  ```

  failed to typecheck **against the exported interface**:

  ```
  TS2322: Type '(client: Redis) => …' is not assignable to
          type '(...args: unknown[]) => …'
  ```

  Scope, precisely: `forRootAsync` is typed by NestJS's `ASYNC_OPTIONS_TYPE`, not
  by this interface, so passing the object **inline** always compiled. Only a
  consumer who annotated it — extracting the options into a
  `const opts: BymaxQueueModuleAsyncOptions = { … }` — hit the error. The
  interface was stricter than the module it describes.

  It is now declared with **method syntax**. `strictFunctionTypes` makes
  parameters contravariant for function-typed _properties_ but leaves method
  parameters bivariant, so the interface accepts a factory that names its
  injected types. This **widens** what is accepted: every factory that compiled
  before still does, the variadic `(...args: unknown[])` form included. Nothing
  needs changing in consumer code.

  Method syntax rather than a looser parameter type, because the factory has to
  stay **callable**: NestJS invokes it with the values `inject` resolves, and a
  consumer may call it directly in a unit test. A `never[]` rest parameter would
  have bought the same assignability and silently cost that —
  `options.useFactory(client)` fails with `TS2345: Argument of type 'Redis' is
not assignable to parameter of type 'never'`.

  Pinned by seven cases in `test/types/public-api.test-d.ts` — typed parameter,
  async, several parameters, zero parameters, the pre-1.0.4 variadic form, and
  two for callability — where `useFactory` was previously pinned by nothing,
  which is why this went unnoticed. Red-checked against **both** rejected
  signatures: the original property form fails the assignability cases, and
  `never[]` fails the callability ones.

  No runtime change, verified rather than asserted: diffed against the published
  `1.0.3` tarball, all four emitted runtime files (`server` and `shared`, `.mjs`
  and `.cjs`) are byte-identical, and only `dist/server/index.d.ts` / `.d.cts`
  differ. The altered source declares types only, so it produces no Stryker
  mutants and the 99.06% score stands.

---

## [1.0.3] — 2026-08-01

Documentation only. `dist/` is byte-identical to `1.0.2` — verified by unpacking
the published tarball and diffing it against a fresh build — so there is no
runtime change of any kind for consumers.

### Fixed

- **The "Example App" link in the README pointed at a path that no longer
  exists.** It resolved to
  `github.com/bymaxone/nest-queue/tree/main/examples/nest-queue-example`, a
  directory that was renamed to `test/consumer-app` in this repository. The link
  returned **404** for anyone reading the package page on npm, which is where a
  README link matters most and where a broken one is least visible to us.

  It now points at [`bymaxone/nest-queue-example`](https://github.com/bymaxone/nest-queue-example),
  the actual reference application.

### Changed

- **The README no longer implies that `test/consumer-app` is a demo.** The two
  artifacts had been sharing one name, and only one of them is something to copy
  from:

  |                                 | What it is                                                                                                                                                                                                |
  | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `bymaxone/nest-queue-example`   | The reference application — an API and a web console exercising every public export against a real Redis. **Start here.**                                                                                 |
  | `test/consumer-app` (this repo) | A typecheck fixture. CI compiles it against the freshly built library on every pull request to catch an ergonomic break in the decorator API that a signature test cannot see. Not published, not a demo. |

---

## [1.0.2] — 2026-07-30

### Security

- **Peer floors raised to exclude known-vulnerable NestJS versions.** The declared
  ranges were `@nestjs/common ^11.0.0` and `@nestjs/core ^11.0.0`, and both
  admitted versions with published advisories:

  | Peer             | Advisory                                                                                                                                    | Vulnerable                    | New floor  |
  | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------- |
  | `@nestjs/common` | [GHSA-cj7v-w2c7-cp7c](https://github.com/advisories/GHSA-cj7v-w2c7-cp7c) — remote code execution via the `Content-Type` header              | `>= 11.0.0-next.1, < 11.0.16` | `^11.0.16` |
  | `@nestjs/core`   | [GHSA-36xv-jgw5-4q75](https://github.com/advisories/GHSA-36xv-jgw5-4q75) — improper neutralization of special elements in downstream output | `<= 11.1.17`                  | `^11.1.18` |

  A peer range is a statement about which versions this library supports. Leaving
  the floor below a published advisory tells a consumer that a vulnerable install
  is a supported one, and nothing in their tooling contradicts it.

  Shipped as a **patch**, which is where a security fix belongs. Choosing a minor
  would have bought nothing: `^1.0.1` — what a consumer almost always declares —
  accepts `1.1.0` just as readily as `1.0.2`, so the same installs are affected
  either way. Only a major would hold it back, and holding a security floor behind
  a major migration is the opposite of what it is for.

  No runtime behaviour changed, and the repository's own dev dependencies were
  already above both floors. A consumer below them sees a peer warning telling
  them to upgrade off a version with a published RCE advisory — which is the
  intended outcome, not collateral damage.

---

## [1.0.1] — 2026-07-30

First release published by CI, and therefore the first carrying an npm provenance
attestation: `1.0.0` had to be published from a maintainer's machine because npm
trusted publishing requires the package to already exist.

### Documentation

- Troubleshooting entry for `ERR_PNPM_IGNORED_BUILDS: msgpackr-extract` on
  install. `msgpackr-extract` is a native optional dependency of BullMQ, and pnpm
  blocks build scripts by default — pnpm 10 warns and installs anyway, pnpm 11
  turns the same block into an error, so it appears on a pnpm upgrade with no
  change on the consumer's side. The entry says whose dependency it is, shows both
  the interactive and the declarative way to approve it, and notes that skipping
  the build is fine because `msgpackr` falls back to a pure-JavaScript
  implementation.

### Internal

- The dogfood smoke test installs its throwaway consumer with `--ignore-scripts`
  and reports the full `spawnSync` outcome — status, signal, spawn error and both
  streams — on failure. Not shipped in the package; recorded because it is what
  made the `v1.0.0` release workflow fail after the publish had already succeeded.

---

## [1.0.0] — 2026-07-30

First public release. The library is feature-complete for the surface described
in `docs/technical_specification.md`, holds 100% line/branch/function/statement
coverage, and ships with zero runtime dependencies.

### Added

- `BymaxQueueModule.forRoot()` and `.forRootAsync()` dynamic module (built on
  `ConfigurableModuleBuilder`; `isGlobal` mapped to `DynamicModule.global` via `setExtras`)
- `QueueService` with typed `enqueue` (native `deduplication` options), `enqueueBulk`,
  `getJob`, `getJobs`, `getMetrics`, `pauseQueue`/`resumeQueue`/`cleanQueue`, and Job
  Schedulers `upsertJobScheduler`/`removeJobScheduler`/`getJobSchedulers`
- `@Processor`, `@Process`, `@OnWorkerEvent` (worker-local, full `Job`), `@OnQueueEvent`
  (global) decorators plus automatic discovery via `DiscoveryService`; `job.updateProgress()`
  and progress event support
- `WorkerRegistry` programmatic API, including `registerSandboxed` for file-based
  out-of-process processors
- `FlowService` (opt-in via `options.flows.enabled`)
- `MetricsService` with TTL cache (opt-in via `options.metrics.enabled`)
- Optional OpenTelemetry `telemetry` passthrough (via `bullmq-otel`, an optional peer dep)
- `QueueLifecycle` bounded graceful-shutdown protocol (bounded drain via `Promise.race` +
  `worker.close(true)`, optional drain, Redis disconnect on Mode B); at-least-once semantics
  documented
- Dual-mode connection (Mode A: bring-your-own ioredis / Mode B: lib-owned), with per-role
  `maxRetriesPerRequest` policy applied automatically
- Subpaths: `.` (server), `./shared` (zero-dep types and constants)
- `'error'` as a subscribable `@OnQueueEvent` name. It carries a real `Error`
  instance rather than the serialized payload every other queue event delivers,
  because it reports a connection fault rather than a job transition
- Peer deps: `@nestjs/common ^11`, `@nestjs/core ^11`, `bullmq ^5.16`, `ioredis ^5`,
  `reflect-metadata ^0.2`; optional `bullmq-otel ^1`
- E2E tests with Testcontainers Redis

### Fixed

- **The configured `prefix` now reaches every BullMQ object.** Only the producer
  `Queue` received `options.prefix`; the `Worker`, `QueueEvents` and `FlowProducer`
  were constructed without it and fell back to BullMQ's default `bull` prefix. With
  any non-default prefix, producers and consumers diverged onto separate keyspaces —
  workers never consumed jobs, event listeners never fired, and flow jobs were
  enqueued where no worker polled. Nothing threw.
- **Explicit `@Inject` on every injectable constructor parameter.** The package
  ships as a tsup/esbuild bundle, and esbuild does not emit
  `emitDecoratorMetadata`. Providers resolved purely by reflected type metadata
  (`QueueService`, `WorkerRegistry`, `QueueEventsRegistry`,
  `ProcessorDiscoveryService`, `QueueLifecycle`) could not be instantiated from
  the built `dist` by a consumer's Nest container.
- **The `exports` map hands CommonJS consumers CommonJS declarations.** With
  `"type": "module"`, TypeScript reads a bare `.d.ts` as ESM, so a `require()`
  consumer landed on ESM declarations. `types` is now declared per condition,
  `main`/`module`/`types` are present for legacy resolution, `./package.json` is
  exported, and the package passes `attw` at the strict profile.

- **Every BullMQ emitter the library creates carries a fallback `error` listener.**
  `Queue`, `Worker`, `QueueEvents` and `FlowProducer` extend Node's `EventEmitter`,
  where emitting `'error'` with no listener **throws** rather than being delivered.
  The library constructs all four on the consumer's behalf, so a transient Redis
  fault surfaced as an uncaught exception in an application that never asked for
  the emitter. The fallback logs and does not consume the event — an
  `@OnWorkerEvent('error')` or `@OnQueueEvent('error')` handler still runs.
- **One owner for shutdown.** `QueueService`, `FlowService` and `ConnectionResolver`
  each exposed `onModuleDestroy`, and NestJS binds lifecycle hooks by method name,
  so Nest invoked them on its own schedule while `QueueLifecycle` also called two
  of them inside its ordered sequence: the flow producer closed twice, and queues
  could close before the bounded drain finished with them. They now expose plain
  methods — `QueueService.closeAll()`, `FlowService.close()`,
  `ConnectionResolver.teardown()` — and `QueueLifecycle` is the only lifecycle hook.
- **Operational failures no longer masquerade as a bad cron.** `upsertJobScheduler`
  wrapped every failure in `INVALID_REPEAT_OPTIONS` with HTTP 400 and "pattern must
  be a valid cron expression", so an unreachable Redis was reported as a client
  mistake — with a status telling the caller not to retry. Faults carrying a string
  `code` now propagate untouched.
- **A malformed `repeat` raises the documented error instead of a `TypeError`.**
  The union forbids it for a TypeScript caller, but plain JavaScript and any
  payload cast from `unknown` reached the `in` operator unchecked. `null`,
  `undefined`, strings, numbers and arrays are rejected as
  `INVALID_REPEAT_OPTIONS`, as is a blank `pattern`.
- **`QueueEventsRegistry.getConnections()` returns a copy.** `ReadonlyMap` is a
  compile-time claim only; the live registry could be cast and mutated.

### Security

- Release pipeline gated behind a manual-approval environment, with SHA-pinned
  actions, tag/version verification, and OIDC provenance from the second release
  onward.

---

## BullMQ version policy

### 1.x — floor `bullmq ^5.16.0`

The `1.x` series floors `peerDependencies.bullmq` at `^5.16.0`, the release that
introduced the Job Schedulers API (`upsertJobScheduler`/`removeJobScheduler`/`getJobSchedulers`).
Current recommended peer: `5.79.1`.

### Forward compatibility with BullMQ v6

This library is **forward-compatible with BullMQ v6 by design**. It exclusively uses
Job Schedulers for recurring jobs and never calls the removed `addRepeatable`/`removeRepeatable`
API, so no public-API break is expected on promotion to v6.

**Promotion trigger.** When the E2E suite is green on both the v5 and v6 matrix, the peer
range will be widened to `^5.16.0 || ^6.0.0` in a minor release. No adapter is needed because
the recurring-jobs surface is unchanged.

**Fallback.** If another API used by the library breaks in BullMQ v6 without a trivial adapter,
a parallel branch will keep the `1.x` line on `^5.16` only, and a `2.x` series will track the
v6 peer range.

---

[Unreleased]: https://github.com/bymaxone/nest-queue/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/bymaxone/nest-queue/compare/v1.5.1...v1.6.0
[1.5.1]: https://github.com/bymaxone/nest-queue/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/bymaxone/nest-queue/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/bymaxone/nest-queue/compare/v1.3.4...v1.4.0
[1.3.4]: https://github.com/bymaxone/nest-queue/compare/v1.3.3...v1.3.4
[1.3.3]: https://github.com/bymaxone/nest-queue/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/bymaxone/nest-queue/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/bymaxone/nest-queue/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/bymaxone/nest-queue/compare/v1.2.37...v1.3.0
[1.2.37]: https://github.com/bymaxone/nest-queue/compare/v1.2.36...v1.2.37
[1.2.36]: https://github.com/bymaxone/nest-queue/compare/v1.2.35...v1.2.36
[1.2.35]: https://github.com/bymaxone/nest-queue/compare/v1.2.34...v1.2.35
[1.2.34]: https://github.com/bymaxone/nest-queue/compare/v1.2.33...v1.2.34
[1.2.33]: https://github.com/bymaxone/nest-queue/compare/v1.2.32...v1.2.33
[1.2.32]: https://github.com/bymaxone/nest-queue/compare/v1.2.31...v1.2.32
[1.2.31]: https://github.com/bymaxone/nest-queue/compare/v1.2.30...v1.2.31
[1.2.30]: https://github.com/bymaxone/nest-queue/compare/v1.2.29...v1.2.30
[1.2.29]: https://github.com/bymaxone/nest-queue/compare/v1.2.28...v1.2.29
[1.2.28]: https://github.com/bymaxone/nest-queue/compare/v1.2.27...v1.2.28
[1.2.27]: https://github.com/bymaxone/nest-queue/compare/v1.2.26...v1.2.27
[1.2.26]: https://github.com/bymaxone/nest-queue/compare/v1.2.25...v1.2.26
[1.2.25]: https://github.com/bymaxone/nest-queue/compare/v1.2.24...v1.2.25
[1.2.24]: https://github.com/bymaxone/nest-queue/compare/v1.2.23...v1.2.24
[1.2.23]: https://github.com/bymaxone/nest-queue/compare/v1.2.22...v1.2.23
[1.2.22]: https://github.com/bymaxone/nest-queue/compare/v1.2.21...v1.2.22
[1.2.21]: https://github.com/bymaxone/nest-queue/compare/v1.2.20...v1.2.21
[1.2.20]: https://github.com/bymaxone/nest-queue/compare/v1.2.19...v1.2.20
[1.2.19]: https://github.com/bymaxone/nest-queue/compare/v1.2.18...v1.2.19
[1.2.18]: https://github.com/bymaxone/nest-queue/compare/v1.2.17...v1.2.18
[1.2.17]: https://github.com/bymaxone/nest-queue/compare/v1.2.16...v1.2.17
[1.2.16]: https://github.com/bymaxone/nest-queue/compare/v1.2.15...v1.2.16
[1.2.15]: https://github.com/bymaxone/nest-queue/compare/v1.2.14...v1.2.15
[1.2.14]: https://github.com/bymaxone/nest-queue/compare/v1.2.13...v1.2.14
[1.2.13]: https://github.com/bymaxone/nest-queue/compare/v1.2.12...v1.2.13
[1.2.12]: https://github.com/bymaxone/nest-queue/compare/v1.2.11...v1.2.12
[1.2.11]: https://github.com/bymaxone/nest-queue/compare/v1.2.10...v1.2.11
[1.2.10]: https://github.com/bymaxone/nest-queue/compare/v1.2.9...v1.2.10
[1.2.9]: https://github.com/bymaxone/nest-queue/compare/v1.2.8...v1.2.9
[1.2.8]: https://github.com/bymaxone/nest-queue/compare/v1.2.7...v1.2.8
[1.2.7]: https://github.com/bymaxone/nest-queue/compare/v1.2.6...v1.2.7
[1.2.6]: https://github.com/bymaxone/nest-queue/compare/v1.2.5...v1.2.6
[1.2.5]: https://github.com/bymaxone/nest-queue/compare/v1.2.4...v1.2.5
[1.2.4]: https://github.com/bymaxone/nest-queue/compare/v1.2.3...v1.2.4
[1.2.3]: https://github.com/bymaxone/nest-queue/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/bymaxone/nest-queue/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/bymaxone/nest-queue/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/bymaxone/nest-queue/compare/v1.0.11...v1.2.0
[1.0.11]: https://github.com/bymaxone/nest-queue/compare/v1.0.10...v1.0.11
[1.0.10]: https://github.com/bymaxone/nest-queue/compare/v1.0.9...v1.0.10
[1.0.9]: https://github.com/bymaxone/nest-queue/compare/v1.0.8...v1.0.9
[1.0.8]: https://github.com/bymaxone/nest-queue/compare/v1.0.7...v1.0.8
[1.0.7]: https://github.com/bymaxone/nest-queue/compare/v1.0.6...v1.0.7
[1.0.6]: https://github.com/bymaxone/nest-queue/releases/tag/v1.0.6
[1.0.5]: https://github.com/bymaxone/nest-queue/releases/tag/v1.0.5
[1.0.4]: https://github.com/bymaxone/nest-queue/releases/tag/v1.0.4
[1.0.3]: https://github.com/bymaxone/nest-queue/releases/tag/v1.0.3
[1.0.2]: https://github.com/bymaxone/nest-queue/releases/tag/v1.0.2
[1.0.1]: https://github.com/bymaxone/nest-queue/releases/tag/v1.0.1
[1.0.0]: https://github.com/bymaxone/nest-queue/releases/tag/v1.0.0
