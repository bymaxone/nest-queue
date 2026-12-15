/**
 * @fileoverview `ProcessorDiscoveryService` — scans all NestJS providers at
 * module initialization time, finds classes annotated with `@Processor`, and
 * wires each one into BullMQ: registers a `Worker` via `WorkerRegistry`, binds
 * `@OnWorkerEvent` listeners directly to the Worker (no extra connection), and
 * binds `@OnQueueEvent` listeners to a lazily-created `QueueEvents` (one extra
 * connection per queue, opened only when needed).
 * @layer server/services
 */

import { HttpStatus, Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common'
import { DiscoveryService } from '@nestjs/core'
import type { InstanceWrapper } from '@nestjs/core/injector/instance-wrapper'
import type { Job } from 'bullmq'
import { WorkerRegistry } from './worker-registry.service'
import { QueueEventsRegistry } from './queue-events-registry.service'
import {
  PROCESSOR_METADATA_KEY,
  PROCESS_HANDLERS_METADATA_KEY,
  WORKER_EVENT_LISTENERS_METADATA_KEY,
  QUEUE_EVENT_LISTENERS_METADATA_KEY
} from '../decorators/metadata-keys.constants'
import type {
  ProcessorMetadata,
  ProcessHandlerMetadata,
  QueueEventListenerMetadata
} from '../interfaces/processor-metadata.interface'
import { QueueException } from '../errors/queue-exception'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'
import { DEFAULT_WORKER_CONCURRENCY } from '../constants/default-options'
import { assertWellFormed } from '../utils/assert-well-formed'
import { logEvent, logFailure, QUEUE_LOG_EVENTS, writeLog } from '../utils/log-event'
import { own, reportFailure } from '../utils/bounded-wait'
import { NativePromise, requireOwnValue } from '../connection/prototype-guard'

// Captured when the module is loaded, so a later write to either global does not decide who is
// registered.
const apply = Reflect.apply
const isPrototypeOf = requireOwnValue(Object.prototype, 'isPrototypeOf')

/** Stable code in the log line of a failing `@OnWorkerEvent` / `@OnQueueEvent` handler. */
const EVENT_HANDLER_FAILED = 'queue.event_handler_failed'

/**
 * The failure of a job that no handler is routed to, built from the intrinsic constructor rather
 * than by `Promise.reject`, which builds it from whatever a host put on the global binding.
 */
function refuseUnrouted(name: string): Promise<never> {
  return own(
    new NativePromise<never>((_, reject) => {
      reject(
        new Error(
          `No handler registered for job name "${name}" on queue — ` +
            'add a matching @Process("name") or a catch-all @Process() method.'
        )
      )
    })
  )
}

/**
 * Minimal event-emitter interface used to attach listeners to BullMQ `Worker`
 * and `QueueEvents` objects without triggering their typed overloads.
 */
interface GenericEmitter {
  on(event: string, listener: (...args: unknown[]) => void): unknown
}

/** Helper shape used to access `.constructor` without triggering unsafe-member-access. */
interface WithConstructor {
  constructor: object
}

/** The listener metadata a decorator wrote on `ctor` under `key`, or none. */
function listenersOf(ctor: unknown, key: string | symbol): QueueEventListenerMetadata[] {
  return (
    (Reflect.getOwnMetadata(key, ctor as object) as QueueEventListenerMetadata[] | undefined) ?? []
  )
}

/**
 * Refuse a processor Nest does not build once at start. For a request or transient provider, or one
 * a dependency made request-scoped, discovery finds an object whose constructor never ran, so its
 * jobs would run with every injected dependency undefined.
 *
 * @param wrapper - Nest's record of the provider.
 * @param ctor - The `@Processor` class.
 * @param queueName - The queue the class names.
 * @throws {QueueException} `WORKER_REGISTRATION_FAILED`, naming the class and its scope.
 */
function assertSingleton(
  wrapper: InstanceWrapper,
  ctor: { name: string },
  queueName: string
): void {
  const isStatic = wrapper.isDependencyTreeStatic()
  if (isStatic && !wrapper.isTransient) return
  throw new QueueException(
    QUEUE_ERROR_CODES.WORKER_REGISTRATION_FAILED,
    HttpStatus.INTERNAL_SERVER_ERROR,
    {
      queueName,
      processor: ctor.name,
      scope: wrapper.isTransient ? 'transient' : 'request',
      reason: 'a @Processor must be a singleton provider'
    }
  )
}

/**
 * Scans all registered NestJS providers at bootstrap, discovers classes
 * annotated with `@Processor`, and wires each into BullMQ:
 *
 * 1. Resolves `@Process` handlers and builds a dispatcher (named → catch-all
 *    → error).
 * 2. Registers a `Worker` for the queue via `WorkerRegistry.register`.
 * 3. Binds every `@OnWorkerEvent` listener to the `Worker` directly — handler
 *    receives the full `Job` with no extra Redis connection.
 * 4. If the class has any `@OnQueueEvent` listeners, calls
 *    `QueueEventsRegistry.getOrCreate` (opening exactly one connection per
 *    queue) and binds each listener to the resulting `QueueEvents` — handler
 *    receives a serialized payload (`jobId` + string fields), NOT the full Job.
 */
@Injectable()
export class ProcessorDiscoveryService implements OnModuleInit {
  private readonly logger = new Logger(ProcessorDiscoveryService.name)
  private readonly registeredQueues = new Set<string>()

  constructor(
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(WorkerRegistry) private readonly workers: WorkerRegistry,
    @Inject(QueueEventsRegistry) private readonly events: QueueEventsRegistry
  ) {}

  /**
   * Entry point called by NestJS after the module is fully initialized.
   * Discovers all `@Processor`-annotated providers and wires them.
   */
  onModuleInit(): void {
    const providers = this.discovery.getProviders()
    const seen = new Set<unknown>()

    for (const wrapper of providers) {
      const instance: unknown = wrapper.instance
      if (!instance) continue

      const ctor = (instance as WithConstructor).constructor
      // An object with no prototype has no constructor and cannot be a processor.
      if (typeof ctor !== 'function') continue

      const processorMeta = Reflect.getOwnMetadata(PROCESSOR_METADATA_KEY, ctor) as
        ProcessorMetadata | undefined
      // A value can carry a `constructor` of its own naming a class whose prototype it lacks.
      // The chain is asked, not `instanceof`, which the class can answer through `Symbol.hasInstance`.
      // Asked only once the metadata is found: an arrow function has no prototype to ask.
      if (!processorMeta) continue
      assertSingleton(wrapper, ctor, processorMeta.queueName)

      // Nest keeps one wrapper per token, so a `useExisting` alias lists the same instance again: one
      // object is one processor, and one unregistered value one warning, however many tokens name
      // it. Two instances of one queue still refuse.
      if (seen.has(instance)) continue
      seen.add(instance)

      if (!apply(isPrototypeOf, ctor.prototype, [instance])) {
        this.warnNotRegistered(processorMeta.queueName)
        continue
      }

      this.wireProcessor(instance as Record<string | symbol, unknown>, ctor, processorMeta)
    }
  }

  /**
   * Say that a provider was left unregistered: its `constructor` names a `@Processor` class, yet the
   * class's prototype is not in its chain, as with a factory that returns a wrapper object. The
   * library cannot tell which class the wrapper stands for, so it registers nothing and reports it.
   *
   * @param queueName - The queue of the `@Processor` class the provider's `constructor` names.
   */
  private warnNotRegistered(queueName: string): void {
    writeLog(
      this.logger,
      'warn',
      logEvent(
        QUEUE_LOG_EVENTS.PROCESSOR_NOT_REGISTERED,
        `A provider names the @Processor class of queue "${queueName}" as its constructor but does ` +
          'not have that class in its prototype chain, so no worker was registered for it. Provide ' +
          'the class itself, or register the worker with WorkerRegistry.register().',
        { queue: queueName }
      )
    )
  }

  /**
   * Build a dispatcher function that routes `job.name` to the correct handler.
   * Named handlers take priority; a catch-all (`@Process()`) handles everything
   * else. Throws if no matching handler is found at job-processing time.
   *
   * @param instance - The provider instance whose methods serve as handlers.
   * @param handlers - Accumulated `@Process` metadata entries for the class.
   * @returns A dispatcher `(job: Job, signal?: AbortSignal) => Promise<unknown>`.
   */
  buildDispatcher(
    instance: Record<string | symbol, unknown>,
    handlers: ProcessHandlerMetadata[]
  ): (job: Job, signal?: AbortSignal) => Promise<unknown> {
    type Handler = (job: Job, signal?: AbortSignal) => Promise<unknown>
    const namedHandlers = new Map<string, Handler>()
    let catchAll: Handler | undefined

    for (const { jobName, methodKey } of handlers) {
      const method = instance[methodKey]
      if (typeof method !== 'function') continue
      const fn = (method as Handler).bind(instance)
      if (jobName !== undefined) {
        assertWellFormed(jobName, '@Process jobName')
        namedHandlers.set(jobName, fn)
      } else {
        catchAll = fn
      }
    }

    return (job: Job, signal?: AbortSignal): Promise<unknown> => {
      const specific = namedHandlers.get(job.name)
      if (specific) return specific(job, signal)
      if (catchAll) return catchAll(job, signal)
      return refuseUnrouted(job.name)
    }
  }

  /**
   * Wire a single discovered processor class: validate uniqueness, register a
   * Worker, bind worker-local and queue-global event listeners.
   *
   * @param instance - The resolved provider instance.
   * @param ctor - The class the instance was found to be.
   * @param processorMeta - Metadata written by `@Processor`.
   */
  private wireProcessor(
    instance: Record<string | symbol, unknown>,
    ctor: object,
    processorMeta: ProcessorMetadata
  ): void {
    const { queueName, workerOptions } = processorMeta
    this.claimQueue(processorMeta)

    const handlers =
      (Reflect.getOwnMetadata(PROCESS_HANDLERS_METADATA_KEY, ctor) as
        ProcessHandlerMetadata[] | undefined) ?? []
    const dispatcher = this.buildDispatcher(instance, handlers)

    const worker = this.workers.register({
      queueName,
      handler: dispatcher,
      options: workerOptions
    })

    this.bindListeners(
      worker,
      instance,
      listenersOf(ctor, WORKER_EVENT_LISTENERS_METADATA_KEY),
      '@OnWorkerEvent'
    )

    const queueListeners = listenersOf(ctor, QUEUE_EVENT_LISTENERS_METADATA_KEY)
    if (queueListeners.length > 0) {
      this.bindListeners(
        this.events.getOrCreate(queueName),
        instance,
        queueListeners,
        '@OnQueueEvent'
      )
    }
  }

  /**
   * Take the queue name for this processor: refuse a second processor for the same queue, and warn
   * when the decorator left `concurrency` to the default.
   *
   * @param processorMeta - Metadata written by `@Processor`.
   * @throws {QueueException} `DUPLICATE_PROCESSOR` when another processor already claimed the queue.
   */
  private claimQueue(processorMeta: ProcessorMetadata): void {
    const { queueName, _warnedNoConcurrency } = processorMeta
    if (this.registeredQueues.has(queueName)) {
      throw new QueueException(
        QUEUE_ERROR_CODES.DUPLICATE_PROCESSOR,
        HttpStatus.INTERNAL_SERVER_ERROR,
        { queueName }
      )
    }
    this.registeredQueues.add(queueName)

    if (_warnedNoConcurrency) {
      writeLog(
        this.logger,
        'warn',
        logEvent(
          QUEUE_LOG_EVENTS.CONCURRENCY_DEFAULTED,
          `Queue "${queueName}": concurrency was not specified — ` +
            `defaulting to concurrency=${String(DEFAULT_WORKER_CONCURRENCY)}. ` +
            'Set an explicit concurrency for production workloads.',
          { queue: queueName, concurrency: DEFAULT_WORKER_CONCURRENCY }
        )
      )
    }
  }

  /**
   * Attach each declared listener that names a method of `instance` to `emitter`, guarded so a
   * failing handler is reported instead of escaping. A name that is not a method is skipped.
   *
   * @param emitter - The Worker or QueueEvents the listeners are bound to.
   * @param instance - The provider the handlers belong to.
   * @param listeners - The metadata written by the event decorator.
   * @param decorator - The decorator's name, for the failure log.
   */
  private bindListeners(
    emitter: GenericEmitter,
    instance: Record<string | symbol, unknown>,
    listeners: readonly QueueEventListenerMetadata[],
    decorator: string
  ): void {
    for (const { eventName, methodKey } of listeners) {
      const method = instance[methodKey]
      if (typeof method === 'function') {
        emitter.on(
          eventName,
          this.guardListener(instance, method as (...args: unknown[]) => unknown, {
            decorator,
            eventName,
            methodKey
          })
        )
      }
    }
  }

  /**
   * Bind an event listener so a failing handler is reported instead of escaping.
   *
   * An `EventEmitter` neither awaits a listener nor catches its throw: a rejected promise becomes
   * an `unhandledRejection`, which ends the process by default, and BullMQ re-emits a synchronous
   * throw as `error`. A failing handler is the consumer's defect, never a reason to
   * stop the application, but it must still be visible, so the failure is logged with the handler
   * and a stable code and the process carries on.
   *
   * @param instance - The provider the handler belongs to (its `this`).
   * @param method - The handler method.
   * @param origin - Which decorator, event and method name the listener comes from.
   * @returns The listener to register on the emitter.
   */
  private guardListener(
    instance: object,
    method: (...args: unknown[]) => unknown,
    origin: { decorator: string; eventName: string; methodKey: string | symbol }
  ): (...args: unknown[]) => void {
    const report = (cause: unknown): void => {
      writeLog(
        this.logger,
        'error',
        logFailure(
          QUEUE_LOG_EVENTS.EVENT_HANDLER_FAILED,
          `${origin.decorator}("${origin.eventName}") handler ` +
            `${instance.constructor.name}.${String(origin.methodKey)} failed ` +
            `(${EVENT_HANDLER_FAILED})`,
          cause,
          { decorator: origin.decorator, eventName: origin.eventName }
        )
      )
    }
    return (...args: unknown[]): void => {
      try {
        void reportFailure(method.apply(instance, args), report)
      } catch (cause) {
        report(cause)
      }
    }
  }
}
