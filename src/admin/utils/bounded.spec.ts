/**
 * @fileoverview Unit tests for the deadline an admin read runs under.
 * @layer admin/utils
 */

import { QueueException } from '@bymax-one/nest-queue'
import { HttpStatus } from '@nestjs/common'
import { bounded, unavailable } from './bounded'

/** The code and details a rejected call carries. */
async function failure(run: Promise<unknown>): Promise<{ code: string; details: unknown }> {
  try {
    await run
  } catch (err) {
    const { error } = (err as QueueException).getResponse() as {
      error: { code: string; details: unknown }
    }
    return { code: error.code, details: error.details }
  }
  throw new Error('no failure')
}

describe('bounded', () => {
  it('returns what the read returned', async () => {
    await expect(bounded('op', 1000, () => Promise.resolve(5))).resolves.toBe(5)
  })

  it('passes a library error through unchanged', async () => {
    const original = new QueueException('queue.job_not_found', HttpStatus.NOT_FOUND)

    await expect(bounded('op', 1000, () => Promise.reject(original))).rejects.toBe(original)
  })

  it('reports any other failure as unavailable without its text', async () => {
    const result = await failure(
      bounded('op', 1000, () => Promise.reject(new Error('redis://user:pass@host failed')))
    )

    expect(result).toStrictEqual({
      code: 'queue.connection_timeout',
      details: { operation: 'op', reason: 'unavailable' }
    })
  })

  it('reports a read that does not answer in time as a timeout', async () => {
    const result = await failure(
      bounded(
        'op',
        20,
        async () =>
          new Promise<never>(() => {
            // never settles
          })
      )
    )

    expect(result).toStrictEqual({
      code: 'queue.connection_timeout',
      details: { operation: 'op', timeoutMs: 20 }
    })
  })
})

describe('bounded and its deadline', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it.each<[string, () => Promise<number>]>([
    ['answers', (): Promise<number> => Promise.resolve(1)],
    ['fails', (): Promise<number> => Promise.reject(new Error('x'))]
  ])('leaves no timer armed once a read that %s has ended', async (_name, run) => {
    jest.useFakeTimers()

    await bounded('op', 60_000, run).catch(() => undefined)

    expect(jest.getTimerCount()).toBe(0)
  })

  it('leaves no timer armed once the prototype guard has refused', async () => {
    jest.useFakeTimers()
    Object.defineProperty(Object.prototype, 'plantedForTest', { value: 1, configurable: true })
    try {
      await expect(bounded('op', 60_000, () => Promise.resolve(1))).rejects.toBeInstanceOf(
        QueueException
      )
    } finally {
      Reflect.deleteProperty(Object.prototype, 'plantedForTest')
    }

    expect(jest.getTimerCount()).toBe(0)
  })
})

describe('unavailable', () => {
  it('is a 503 carrying the operation and the detail', () => {
    expect(unavailable('x', { reason: 'y' }).getStatus()).toBe(503)
  })
})

describe('the step bounded hands to run', () => {
  it('starts a read while the call is open', async () => {
    const read = jest.fn().mockResolvedValue(7)

    const answer = await bounded('op', 1000, (step) => step(read))

    expect(answer).toBe(7)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('refuses at once, without starting the read, once the call has timed out', async () => {
    const read = jest.fn().mockResolvedValue(7)
    let late: Promise<unknown> = Promise.resolve()

    await bounded('op', 10, (step) => {
      late = new Promise<void>((resolve) => setTimeout(resolve, 40)).then(() => step(read))
      return late
    }).catch(() => undefined)
    const outcome = await late.catch((e: unknown) => e)

    expect(read).not.toHaveBeenCalled()
    expect((outcome as { getResponse: () => unknown }).getResponse()).toMatchObject({
      error: { code: 'queue.connection_timeout', details: { operation: 'op', reason: 'expired' } }
    })
  })
})
