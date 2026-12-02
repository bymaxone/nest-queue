/**
 * @fileoverview Unit tests for the `@Process` method decorator.
 * @layer server/decorators
 */

import 'reflect-metadata'
import { Process } from './process.decorator'
import { PROCESS_HANDLERS_METADATA_KEY } from './metadata-keys.constants'
import type { ProcessHandlerMetadata } from '../interfaces/processor-metadata.interface'
import { present } from '../../../test/tooling/present'

describe('@Process decorator', () => {
  it('pushes a catch-all entry (no jobName) when called without arguments', () => {
    // @Process() with no name registers as the catch-all handler for all jobs.
    class Proc {
      @Process()
      handle(): void {
        return undefined
      }
    }

    const entries = Reflect.getMetadata(
      PROCESS_HANDLERS_METADATA_KEY,
      Proc
    ) as ProcessHandlerMetadata[]
    expect(entries).toHaveLength(1)
    expect(present(entries[0]).jobName).toBeUndefined()
    expect(present(entries[0]).methodKey).toBe('handle')
    // The key itself is absent, not present-and-undefined: a host that tests `'jobName' in entry`
    // must see a catch-all as one.
    expect(Object.keys(present(entries[0]))).toEqual(['methodKey'])
  })

  it('pushes a named entry when a jobName is supplied', () => {
    // @Process('send') registers a handler targeted at jobs named 'send'.
    class Proc {
      @Process('send')
      handleSend(): void {
        return undefined
      }
    }

    const entries = Reflect.getMetadata(
      PROCESS_HANDLERS_METADATA_KEY,
      Proc
    ) as ProcessHandlerMetadata[]
    expect(entries).toHaveLength(1)
    expect(present(entries[0]).jobName).toBe('send')
    expect(present(entries[0]).methodKey).toBe('handleSend')
  })

  it('accumulates multiple @Process entries without overwriting', () => {
    // Multiple decorators on the same class must all be preserved.
    class Proc {
      @Process('send')
      handleSend(): void {
        return undefined
      }

      @Process('retry')
      handleRetry(): void {
        return undefined
      }

      @Process()
      handleDefault(): void {
        return undefined
      }
    }

    const entries = Reflect.getMetadata(
      PROCESS_HANDLERS_METADATA_KEY,
      Proc
    ) as ProcessHandlerMetadata[]
    expect(entries).toHaveLength(3)
    const keys = entries.map((e) => e.methodKey)
    expect(keys).toContain('handleSend')
    expect(keys).toContain('handleRetry')
    expect(keys).toContain('handleDefault')
  })

  it('records the correct method key for symbol-keyed methods', () => {
    // Symbol keys must be preserved exactly for the discovery service to resolve handlers.
    const sym = Symbol('myHandler')
    class Proc {
      @Process('task')
      [sym](): void {
        return undefined
      }
    }

    const entries = Reflect.getMetadata(
      PROCESS_HANDLERS_METADATA_KEY,
      Proc
    ) as ProcessHandlerMetadata[]
    expect(present(entries[0]).methodKey).toBe(sym)
  })
})
