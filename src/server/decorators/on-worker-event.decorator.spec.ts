/**
 * @fileoverview Unit tests for the `@OnWorkerEvent` method decorator.
 * @layer server/decorators
 */

import 'reflect-metadata'
import { OnWorkerEvent } from './on-worker-event.decorator'
import {
  WORKER_EVENT_LISTENERS_METADATA_KEY,
  QUEUE_EVENT_LISTENERS_METADATA_KEY
} from './metadata-keys.constants'
import type { QueueEventListenerMetadata } from '../interfaces/processor-metadata.interface'
import { present } from '../../../test/tooling/present'

describe('@OnWorkerEvent decorator', () => {
  it('writes a listener entry under the WORKER key for the completed event', () => {
    // Worker-local listeners must live under the worker-specific metadata key.
    class Proc {
      @OnWorkerEvent('completed')
      onCompleted(): void {
        return undefined
      }
    }

    const entries = Reflect.getMetadata(
      WORKER_EVENT_LISTENERS_METADATA_KEY,
      Proc
    ) as QueueEventListenerMetadata[]
    expect(entries).toHaveLength(1)
    expect(present(entries[0]).eventName).toBe('completed')
    expect(present(entries[0]).methodKey).toBe('onCompleted')
  })

  it('accumulates multiple @OnWorkerEvent decorators without overwriting', () => {
    // Multiple worker-event listeners on the same class must all be preserved.
    class Proc {
      @OnWorkerEvent('completed')
      onCompleted(): void {
        return undefined
      }

      @OnWorkerEvent('failed')
      onFailed(): void {
        return undefined
      }

      @OnWorkerEvent('progress')
      onProgress(): void {
        return undefined
      }
    }

    const entries = Reflect.getMetadata(
      WORKER_EVENT_LISTENERS_METADATA_KEY,
      Proc
    ) as QueueEventListenerMetadata[]
    expect(entries).toHaveLength(3)
    const events = entries.map((e) => e.eventName)
    expect(events).toContain('completed')
    expect(events).toContain('failed')
    expect(events).toContain('progress')
  })

  it('does NOT write to the QUEUE_EVENT key (separate Symbol keys for worker vs global)', () => {
    // Worker listeners and queue-event listeners must use separate metadata keys.
    class Proc {
      @OnWorkerEvent('active')
      onActive(): void {
        return undefined
      }
    }

    const queueEntries: unknown = Reflect.getMetadata(QUEUE_EVENT_LISTENERS_METADATA_KEY, Proc)
    expect(queueEntries).toBeUndefined()
  })

  it('records the error event correctly', () => {
    // Infrastructure events like error, closing, closed must also be storable.
    class Proc {
      @OnWorkerEvent('error')
      onError(): void {
        return undefined
      }
    }

    const entries = Reflect.getMetadata(
      WORKER_EVENT_LISTENERS_METADATA_KEY,
      Proc
    ) as QueueEventListenerMetadata[]
    expect(present(entries[0]).eventName).toBe('error')
  })
})
