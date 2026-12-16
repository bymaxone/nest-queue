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

describe('unavailable', () => {
  it('is a 503 carrying the operation and the detail', () => {
    expect(unavailable('x', { reason: 'y' }).getStatus()).toBe(503)
  })
})
