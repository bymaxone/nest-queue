/**
 * @fileoverview Unit tests for FlowService. The BullMQ `FlowProducer` is mocked
 * so no real Redis connection is required.
 * @layer server/services
 */

import { Logger } from '@nestjs/common'
import { EventEmitter } from 'node:events'
import type { FlowJob, JobNode, Telemetry } from 'bullmq'
import { FlowService } from './flow.service'
import { QueueException } from '../errors/queue-exception'
import { QUEUE_ERROR_CODES } from '../constants/error-codes'
import type { ConnectionResolver } from './connection-resolver.service'

/** Minimal mock of the BullMQ FlowProducer returned by the mocked constructor. */
interface MockFlowProducer {
  add: jest.Mock
  addBulk: jest.Mock
  close: jest.MockedFunction<() => Promise<void>>
}

const producerInstances: MockFlowProducer[] = []
const producerConstructorArgs: unknown[][] = []

jest.mock('bullmq', () => ({
  QueueKeys: jest.requireActual<{ QueueKeys: unknown }>('bullmq').QueueKeys,
  FlowProducer: jest.fn().mockImplementation((...args: unknown[]) => {
    producerConstructorArgs.push(args)
    const instance = Object.assign(new EventEmitter(), {
      add: jest.fn(),
      addBulk: jest.fn(),
      close: jest.fn<Promise<void>, []>().mockResolvedValue(undefined)
    })
    producerInstances.push(instance)
    return instance
  })
}))

const fakeClient = { id: 'flow-client' }

/** Build a ConnectionResolver stub returning a fixed client. */
function makeConnection(): ConnectionResolver {
  return { getClient: jest.fn().mockReturnValue(fakeClient) } as unknown as ConnectionResolver
}

/** Extract the error code carried by a QueueException response body. */
function codeOf(err: unknown): string {
  return ((err as QueueException).getResponse() as { error: { code: string } }).error.code
}

beforeEach(() => {
  producerInstances.length = 0
  producerConstructorArgs.length = 0
})

describe('FlowService — enabled', () => {
  it('constructs a FlowProducer on the main connection', () => {
    // When enabled, the producer is built with the resolver's Queue-role client.
    new FlowService(makeConnection(), true, 'bull')

    expect(producerConstructorArgs).toHaveLength(1)
    const [opts] = producerConstructorArgs[0] as [{ connection: unknown }]
    expect(opts.connection).toBe(fakeClient)
  })

  it('delegates add to the underlying producer', async () => {
    // add forwards the flow definition unchanged and returns the producer result.
    const service = new FlowService(makeConnection(), true, 'bull')
    const flow = { name: 'root', queueName: 'pdf', data: {} } as FlowJob
    const node = { job: { id: '1' } } as unknown as JobNode
    producerInstances[0]?.add.mockResolvedValue(node)

    await expect(service.add(flow)).resolves.toBe(node)
    expect(producerInstances[0]?.add).toHaveBeenCalledWith(flow)
  })

  it('adds each tree of addBulk with one producer call and returns the nodes in input order', async () => {
    // BullMQ's own bulk call skips a tree that failed, so each tree is added on its own.
    const service = new FlowService(makeConnection(), true, 'bull')
    const flows = [
      { name: 'a', queueName: 'q', data: {} },
      { name: 'b', queueName: 'q', data: {} }
    ] as FlowJob[]
    const nodes = [{ job: { id: '1' } }, { job: { id: '2' } }] as unknown as JobNode[]
    producerInstances[0]?.add.mockResolvedValueOnce(nodes[0]).mockResolvedValueOnce(nodes[1])

    await expect(service.addBulk(flows)).resolves.toStrictEqual(nodes)
    expect(producerInstances[0]?.add.mock.calls).toEqual([[flows[0]], [flows[1]]])
    expect(producerInstances[0]?.addBulk).not.toHaveBeenCalled()
  })

  it('returns the underlying producer from getProducer', () => {
    // getProducer exposes the constructed FlowProducer instance.
    const service = new FlowService(makeConnection(), true, 'bull')

    expect(service.getProducer()).toBe(producerInstances[0])
  })

  it('passes the configured telemetry into the FlowProducer constructor', () => {
    // A configured telemetry instance reaches the producer so spans propagate to children.
    const telemetry = { name: 'sentinel-telemetry' } as unknown as Telemetry
    new FlowService(makeConnection(), true, 'bull', telemetry)

    const [opts] = producerConstructorArgs[0] as [{ telemetry?: unknown }]
    expect(opts.telemetry).toBe(telemetry)
  })

  it('passes the configured prefix into the FlowProducer constructor', () => {
    // The producer must use the same key prefix as the Queue so flow jobs land
    // in the keyspace the workers poll; a non-default prefix breaks otherwise.
    new FlowService(makeConnection(), true, 'tenant:flows')

    const [opts] = producerConstructorArgs[0] as [{ prefix?: unknown }]
    expect(opts.prefix).toBe('tenant:flows')
  })

  it('omits the telemetry key when telemetry is not configured', () => {
    // Without telemetry, the producer options never carry the key.
    new FlowService(makeConnection(), true, 'bull')

    const [opts] = producerConstructorArgs[0] as [Record<string, unknown>]
    expect('telemetry' in opts).toBe(false)
  })
})

describe('FlowService — disabled', () => {
  it('does not construct a FlowProducer', () => {
    // When disabled, no producer is built (no Redis connection is opened).
    new FlowService(makeConnection(), false, 'bull')

    expect(producerConstructorArgs).toHaveLength(0)
  })

  it('throws FLOW_DISABLED (503) from add', async () => {
    // add is guarded and rejects with the typed disabled error.
    const service = new FlowService(makeConnection(), false, 'bull')

    await expect(service.add({} as FlowJob)).rejects.toBeInstanceOf(QueueException)
    await service.add({} as FlowJob).catch((err: unknown) => {
      expect(codeOf(err)).toBe(QUEUE_ERROR_CODES.FLOW_DISABLED)
      expect((err as QueueException).getStatus()).toBe(503)
    })
  })

  it('refuses a polluted prototype before it reports that flows are disabled', async () => {
    // The guard is the first thing addBulk does, ahead of every other check.
    const service = new FlowService(makeConnection(), false, 'bull')
    ;(Object.prototype as Record<string, unknown>).polluted = 1

    try {
      await service.addBulk([]).then(
        () => {
          throw new Error('addBulk resolved')
        },
        (err: unknown) => {
          expect(codeOf(err)).toBe(QUEUE_ERROR_CODES.INVALID_OPTIONS)
        }
      )
    } finally {
      void Reflect.deleteProperty(Object.prototype, 'polluted')
    }
  })

  it('throws FLOW_DISABLED from addBulk', async () => {
    // addBulk is guarded the same way as add.
    const service = new FlowService(makeConnection(), false, 'bull')

    await expect(service.addBulk([])).rejects.toBeInstanceOf(QueueException)
  })

  it('throws FLOW_DISABLED from getProducer', () => {
    // getProducer cannot return a producer that was never created.
    const service = new FlowService(makeConnection(), false, 'bull')

    expect(() => service.getProducer()).toThrow(QueueException)
  })
})

describe('FlowService — close', () => {
  it('closes the producer when active', async () => {
    // Shutdown closes the active producer a single time.
    const service = new FlowService(makeConnection(), true, 'bull')

    await service.close()

    expect(producerInstances[0]?.close).toHaveBeenCalledTimes(1)
  })

  it('waits for the producer close to settle', async () => {
    // Shutdown must not move on while the producer is still closing.
    const service = new FlowService(makeConnection(), true, 'bull')
    let release = (): void => undefined
    producerInstances[0]?.close.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve
      })
    )
    let closed = false

    const closing = service.close().then(() => {
      closed = true
    })
    // Heard now, so an assertion that fails before the await cannot leave a rejection unhandled.
    void closing.catch(() => undefined)
    await new Promise((resolve) => setImmediate(resolve))

    expect(closed).toBe(false)
    release()
    await closing
    expect(closed).toBe(true)
  })

  it('swallows a close rejection', async () => {
    // A failing close must not abort the shutdown sequence.
    const service = new FlowService(makeConnection(), true, 'bull')
    producerInstances[0]?.close.mockRejectedValue(new Error('close failed'))

    await expect(service.close()).resolves.toBeUndefined()
  })

  it('is a no-op when inactive', async () => {
    // With no producer there is nothing to close.
    const service = new FlowService(makeConnection(), false, 'bull')

    await expect(service.close()).resolves.toBeUndefined()
    expect(producerInstances).toHaveLength(0)
  })

  it('survives an error emitted by the FlowProducer nobody subscribed to', () => {
    // BullMQ's FlowProducer extends EventEmitter, where emitting 'error' with no
    // listener THROWS. The producer is created by the library, so a transient
    // Redis fault would otherwise become an uncaught exception in the consumer's
    // process. The queue slot reads `*` because one producer spans every queue.
    new FlowService(makeConnection(), true, 'bull')
    const producer = producerInstances[0] as unknown as EventEmitter
    const logSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    try {
      expect(() => {
        producer.emit('error', new Error('Connection is closed'))
      }).not.toThrow()
      expect(logSpy).toHaveBeenCalledWith({
        event: 'QUEUE_EMITTER_ERROR',
        message: 'FlowProducer for queue "*" emitted an error',
        kind: 'FlowProducer',
        queue: '*',
        err: new Error('Connection is closed')
      })
    } finally {
      logSpy.mockRestore()
    }
  })
})
