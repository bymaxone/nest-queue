/**
 * @fileoverview The actions of the administration surface on the queues a host declared as
 * actionable: pause, resume, retry one failed job, remove one job. Every action names who acts, is
 * checked against the frozen declaration before a queue is opened (so a name from a request can
 * never create one), and runs under the same deadline and error mapping as a read. The service has
 * no authorization of its own: whoever can call it can act on every actionable queue.
 * @layer admin/services
 */

import { HttpStatus, Inject, Injectable } from '@nestjs/common'
import {
  BYMAX_QUEUE_RESOLVED_OPTIONS,
  QUEUE_ERROR_CODES,
  QueueException,
  QueueService
} from '@bymax-one/nest-queue'

import { hasLoneSurrogate } from '../../server/utils/assert-well-formed'
import { BYMAX_QUEUE_ADMIN_OPTIONS } from '../bymax-queue-admin.constants'
import { MAX_JOB_ID_LENGTH } from '../constants/admin-defaults'
import type {
  ResolvedAdminDeclaration,
  ResolvedAdminOptions
} from '../interfaces/admin-module-options.interface'
import type {
  QueueActionContext,
  QueuePauseResult,
  RemoveJobResult,
  RetryJobResult
} from '../types/admin.types'
import { bounded } from '../utils/bounded'
import { invalidQuery } from '../utils/params'

/** The part of the module's resolved options this service reads. */
interface ModuleOptionsView {
  readonly enqueueTimeoutMs: number
}

/** A refusal with no detail beyond its code. */
function refusal(code: string, status: HttpStatus): QueueException {
  return new QueueException(code, status)
}

/** Whether `value` is a non-empty string. */
function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

/**
 * Administrative actions on declared, actionable queues.
 *
 * @example
 * await actions.pauseQueue('email', { actor: { id: user.id, tenantId: user.tenantId } })
 */
@Injectable()
export class QueueActionsService {
  readonly #declared: ReadonlyMap<string, ResolvedAdminDeclaration>
  readonly #timeoutMs: number

  constructor(
    @Inject(BYMAX_QUEUE_ADMIN_OPTIONS) options: ResolvedAdminOptions,
    @Inject(QueueService) private readonly queues: QueueService,
    @Inject(BYMAX_QUEUE_RESOLVED_OPTIONS) module: ModuleOptionsView
  ) {
    this.#declared = new Map(options.queues.map((queue) => [queue.name, queue]))
    this.#timeoutMs = options.timeoutMs ?? module.enqueueTimeoutMs
  }

  /**
   * Stop the queue's workers from taking new jobs. Pausing a paused queue succeeds.
   *
   * @param queueName - A declared, actionable queue name.
   * @param context - Who acts.
   * @returns The queue's name and `isPaused: true`.
   * @throws {QueueException} `QUEUE_NOT_FOUND` (404); `QUEUE_NOT_ACTIONABLE` (409);
   *   `AUDIT_ACTOR_REQUIRED` (400); `CONNECTION_TIMEOUT` (503).
   */
  async pauseQueue(queueName: string, context: QueueActionContext): Promise<QueuePauseResult> {
    const queue = this.#admit(queueName, context)
    await bounded('pauseQueue', this.#timeoutMs, (step) =>
      step(() => this.queues.pauseQueue(queue.name))
    )
    return { name: queue.name, isPaused: true }
  }

  /**
   * Let the queue's workers take jobs again. Resuming a queue that is not paused succeeds.
   *
   * @param queueName - A declared, actionable queue name.
   * @param context - Who acts.
   * @returns The queue's name and `isPaused: false`.
   * @throws {QueueException} As {@link QueueActionsService.pauseQueue}.
   */
  async resumeQueue(queueName: string, context: QueueActionContext): Promise<QueuePauseResult> {
    const queue = this.#admit(queueName, context)
    await bounded('resumeQueue', this.#timeoutMs, (step) =>
      step(() => this.queues.resumeQueue(queue.name))
    )
    return { name: queue.name, isPaused: false }
  }

  /**
   * Move one failed job back to waiting. The job is untouched when it is in any other state.
   *
   * @param queueName - A declared, actionable queue name.
   * @param jobId - The job id: a non-empty, well-formed string of at most 255 characters.
   * @param context - Who acts.
   * @returns The id and `state: 'waiting'`.
   * @throws {QueueException} `QUEUE_NOT_FOUND` (404); `QUEUE_NOT_ACTIONABLE` (409);
   *   `AUDIT_ACTOR_REQUIRED` (400); `INVALID_QUERY` (400) for a bad id; `JOB_NOT_FOUND` (404);
   *   `INVALID_JOB_STATE` (409) when the job is not failed; `CONNECTION_TIMEOUT` (503), after which the
   *   outcome is unknown: read the job's state before retrying.
   */
  async retryJob(
    queueName: string,
    jobId: string,
    context: QueueActionContext
  ): Promise<RetryJobResult> {
    const queue = this.#admit(queueName, context)
    const id = this.#jobId(jobId)
    const outcome = await bounded('retryJob', this.#timeoutMs, (step) =>
      step(() => this.queues.retryJob(queue.name, id))
    )
    if (outcome === 'missing') throw refusal(QUEUE_ERROR_CODES.JOB_NOT_FOUND, HttpStatus.NOT_FOUND)
    if (outcome === 'not-failed') {
      throw refusal(QUEUE_ERROR_CODES.INVALID_JOB_STATE, HttpStatus.CONFLICT)
    }
    return { id, state: 'waiting' }
  }

  /**
   * Remove one job that has finished, is waiting or is delayed. The children of a flow job are left
   * where they are. A job that does not exist is reported as `missing`, not as an error.
   *
   * @param queueName - A declared, actionable queue name.
   * @param jobId - The job id: a non-empty, well-formed string of at most 255 characters.
   * @param context - Who acts.
   * @returns The id and `removed` or `missing`.
   * @throws {QueueException} `QUEUE_NOT_FOUND` (404); `QUEUE_NOT_ACTIONABLE` (409);
   *   `AUDIT_ACTOR_REQUIRED` (400); `INVALID_QUERY` (400) for a bad id; `INVALID_JOB_STATE` (409)
   *   when the job is being processed; `CONNECTION_TIMEOUT` (503), after which the outcome is
   *   unknown: read the job's state before removing again.
   */
  async removeJob(
    queueName: string,
    jobId: string,
    context: QueueActionContext
  ): Promise<RemoveJobResult> {
    const queue = this.#admit(queueName, context)
    const id = this.#jobId(jobId)
    const outcome = await bounded('removeJob', this.#timeoutMs, (step) =>
      step(() => this.queues.removeJob(queue.name, id))
    )
    if (outcome === 'not-removable') {
      throw refusal(QUEUE_ERROR_CODES.INVALID_JOB_STATE, HttpStatus.CONFLICT)
    }
    return { id, status: outcome }
  }

  /**
   * The declaration an action may run on, checked in the order that leaks least: the name against
   * the declaration (404, nothing opened), then `isActionable` (409), then the actor (400).
   */
  #admit(queueName: string, context: QueueActionContext): ResolvedAdminDeclaration {
    const queue = this.#declared.get(queueName)
    if (queue === undefined) {
      throw refusal(QUEUE_ERROR_CODES.QUEUE_NOT_FOUND, HttpStatus.NOT_FOUND)
    }
    if (!queue.isActionable) {
      throw refusal(QUEUE_ERROR_CODES.QUEUE_NOT_ACTIONABLE, HttpStatus.CONFLICT)
    }
    const actor = (context as { actor?: unknown } | null | undefined)?.actor
    const { id, tenantId } = (typeof actor === 'object' && actor !== null ? actor : {}) as {
      id?: unknown
      tenantId?: unknown
    }
    if (!isText(id) || (tenantId !== undefined && typeof tenantId !== 'string')) {
      throw refusal(QUEUE_ERROR_CODES.AUDIT_ACTOR_REQUIRED, HttpStatus.BAD_REQUEST)
    }
    return queue
  }

  /** A job id of the caller's, or `INVALID_QUERY`. */
  #jobId(jobId: unknown): string {
    if (!isText(jobId) || jobId.length > MAX_JOB_ID_LENGTH || hasLoneSurrogate(jobId)) {
      throw invalidQuery('jobId')
    }
    return jobId
  }
}
