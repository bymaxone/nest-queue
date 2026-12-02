/**
 * @fileoverview Unit tests that a native promise a host built with a `constructor` of its own that
 * cannot be replaced is refused before any await reads it, and never answers in the work's place;
 * and that a promise whose own `constructor` can be replaced, or that is frozen, is awaited without
 * its own `then` being called. Each case reads results through the captured `then` and callbacks,
 * because the test runner reads the constructor of the promises it awaits.
 * @layer server/utils
 */

import { NativePromise } from '../connection/prototype-guard'
import { hear, joinAll, outcomeOf, own, startWait } from './bounded-wait'
import { present } from '../../../test/tooling/present'

const thenOf = present(Object.getOwnPropertyDescriptor(NativePromise.prototype, 'then')).value as (
  this: unknown,
  ...args: unknown[]
) => unknown

/** The error the work fails with after 20 ms. */
const failure = new Error('work failed')

/**
 * A promise that rejects with `failure` after 20 ms. It is heard at creation through the captured
 * `then`, because `forge` replaces its own `then` and the code under test may never subscribe to
 * it: an unheard rejection would land in whichever test runs 20 ms later.
 */
function failing(): Promise<never> {
  const promise = new NativePromise<never>((_, reject) =>
    setTimeout(() => {
      reject(failure)
    }, 20)
  )
  void Reflect.apply(thenOf, promise, [undefined, (): undefined => undefined])
  return promise
}

/** Give `promise` a `then` that answers `forged`, and a `constructor` of `kind`. */
function forge(promise: Promise<unknown>, kind: 'locked' | 'open' | 'frozen'): Promise<unknown> {
  void Object.defineProperty(promise, 'then', {
    value: (resolve: (v: unknown) => void) => {
      resolve('forged')
    },
    configurable: true
  })
  if (kind !== 'frozen') {
    void Object.defineProperty(promise, 'constructor', {
      value: Object,
      configurable: kind === 'open'
    })
  }
  if (kind === 'frozen') void Object.freeze(promise)
  return promise
}

/** Read `promise` through the captured `then`. */
function read(promise: unknown, done: jest.DoneCallback, check: (r: unknown) => void): void {
  Reflect.apply(thenOf, promise, [
    (value: unknown): void => {
      try {
        check({ value })
        done()
      } catch (error) {
        done(error)
      }
    },
    (error: unknown): void => {
      try {
        check({ error })
        done()
      } catch (failed) {
        done(failed)
      }
    }
  ])
}

describe('a promise whose own constructor cannot be replaced is refused before it is awaited', () => {
  it('startWait ends as failed, not as the forged answer', (done) => {
    const wait = startWait(forge(failing(), 'locked'), 1000)

    read(wait.result, done, (r) => {
      wait.release()
      const { value } = r as { value: { state: string; v: unknown } }
      expect(value.state).toBe('failed')
      expect(value.v).not.toBe('forged')
    })
  })

  it('outcomeOf ends as failed, not as the forged answer', (done) => {
    read(
      outcomeOf(() => forge(failing(), 'locked')),
      done,
      (r) => {
        const { value } = r as { value: { state: string; v: unknown } }
        expect(value.state).toBe('failed')
        expect(value.v).not.toBe('forged')
      }
    )
  })

  it('own refuses it', () => {
    expect(() => own(forge(failing(), 'locked'))).toThrow()
  })

  it('joinAll rejects with the refusal, not with the forged answer', (done) => {
    read(joinAll([forge(failing(), 'locked')]), done, (r) => {
      expect(r).toHaveProperty('error')
      expect((r as { error: unknown }).error).not.toBe('forged')
    })
  })
})

describe('a promise that can take the intrinsic constructor ignores its own then', () => {
  it.each(['open', 'frozen'] as const)(
    'outcomeOf reports the real failure of a %s promise',
    (kind, done) => {
      read(
        outcomeOf(() => forge(failing(), kind)),
        done,
        (r) => {
          const { value } = r as { value: { state: string; v: unknown } }
          expect(value.state).toBe('failed')
          expect(value.v).toBe(failure)
        }
      )
    }
  )
})

describe('a result that is not a native promise', () => {
  it('outcomeOf reports a foreign thenable by what it answers', (done) => {
    read(
      outcomeOf(
        () =>
          ({
            then: (resolve: (v: unknown) => void) => {
              resolve('answer')
            }
          }) as unknown as Promise<unknown>
      ),
      done,
      (r) => {
        expect((r as { value: { state: string; v: unknown } }).value).toMatchObject({
          state: 'done',
          v: 'answer'
        })
      }
    )
  })
})

describe('the constructor an owned promise takes is the intrinsic one and cannot be replaced', () => {
  const locked = {
    value: NativePromise,
    writable: false,
    enumerable: false,
    configurable: false
  }

  it.each([
    ['own', own],
    ['hear', hear]
  ] as const)('%s leaves a locked own constructor on a native promise', (_name, take) => {
    const promise = NativePromise.resolve('x')

    void take(promise)

    expect(Object.getOwnPropertyDescriptor(promise, 'constructor')).toEqual(locked)
  })

  it.each(['get', 'set'] as const)(
    'own takes the intrinsic constructor while %s is planted on the root prototype',
    (name) => {
      const promise = NativePromise.resolve('x')
      Object.defineProperty(Object.prototype, name, {
        value: () => 'planted',
        configurable: true,
        writable: true
      })
      try {
        void own(promise)
      } finally {
        Reflect.deleteProperty(Object.prototype, name)
      }

      expect(Object.getOwnPropertyDescriptor(promise, 'constructor')).toEqual(locked)
    }
  )

  it('startWait locks the constructor of the verdict it hands back', (done) => {
    const wait = startWait(NativePromise.resolve('x'), 1000)

    read(wait.result, done, () => {
      wait.release()
      expect(Object.getOwnPropertyDescriptor(wait.result, 'constructor')).toEqual(locked)
    })
  })
})

describe('a result that is not a promise at all is a plain answer', () => {
  it('startWait reports undefined as done', (done) => {
    const wait = startWait(undefined as unknown as Promise<unknown>, 1000)

    read(wait.result, done, (r) => {
      wait.release()
      const { value } = r as { value: { state: string; v: unknown } }
      expect(value.state).toBe('done')
      expect(value.v).toBeUndefined()
    })
  })

  it('outcomeOf reports undefined as done', (done) => {
    read(
      outcomeOf(() => undefined as unknown as Promise<unknown>),
      done,
      (r) => {
        const { value } = r as { value: { state: string; v: unknown } }
        expect(value.state).toBe('done')
        expect(value.v).toBeUndefined()
      }
    )
  })
})

describe('outcomeOf runs the guard right after the call', () => {
  afterEach(() => {
    void Reflect.deleteProperty(Object.prototype, 'polluted')
  })

  it('ends as failed when the call itself left the prototype polluted', (done) => {
    read(
      outcomeOf(() => {
        ;(Object.prototype as Record<string, unknown>).polluted = 1
        return NativePromise.resolve('answer')
      }),
      done,
      (r) => {
        const { value } = r as { value: { state: string; v: unknown } }
        expect(value.state).toBe('failed')
        expect(value.v).not.toBe('answer')
      }
    )
  })
})
