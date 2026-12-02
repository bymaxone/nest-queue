/**
 * @fileoverview Unit tests for the built-ins each module takes with `requireOwnValue` when it loads.
 * Each row loads the module in an isolated registry while the built-in is an accessor that answers
 * the real function, which `ownValue` reads as no value, and puts the data property back afterwards.
 * The module must refuse to load, naming the built-in, rather than load with nothing in its place.
 * @layer server/connection
 */

import * as Discovery from '../services/processor-discovery.service'
import * as Registry from '../services/worker-registry.service'
import * as Wait from '../utils/bounded-wait'
import * as Guard from './prototype-guard'
import { present } from '../../../test/tooling/present'

/** Runs `body` while `owner[key]` is an accessor that answers the original value. */
function whileAccessor<T>(owner: object, key: PropertyKey, body: () => T): T {
  const original = present(Object.getOwnPropertyDescriptor(owner, key))
  const value: unknown = original.value
  Object.defineProperty(owner, key, { configurable: true, enumerable: false, get: () => value })
  try {
    return body()
  } finally {
    Object.defineProperty(owner, key, original)
  }
}

/** Loads `path` in an isolated registry and returns what it exports. */
function load(path: string): object {
  let loaded: object | undefined
  jest.isolateModules(() => {
    loaded = jest.requireActual<object>(path)
  })
  return present(loaded)
}

/** What loading `path` throws, or `undefined` when it loads. */
function loadFailure(path: string): unknown {
  try {
    load(path)
  } catch (error) {
    return error
  }
  return undefined
}

const GUARD = './prototype-guard'

describe('a built-in a module takes when it loads', () => {
  /**
   * Scenario: each module is loaded in an isolated registry with every built-in as it is.
   * Expectation: each load is a copy distinct from the ordinary import, so the rows below read the
   * registry they isolate. The ordinary imports keep this file among the tests Stryker runs for these
   * modules, since its runner selects tests by the modules they import.
   */
  it.each([
    [GUARD, Guard],
    ['../utils/bounded-wait', Wait],
    ['../services/worker-registry.service', Registry],
    ['../services/processor-discovery.service', Discovery]
  ])('loads %s as a copy of the import', (path, imported) => {
    expect(load(path)).not.toBe(imported)
  })

  /**
   * Scenario: the guard loads while `Function.prototype.toString` or `RegExp.prototype.test` is an
   * accessor.
   * Expectation: the load throws a `TypeError` that names the built-in.
   */
  it.each([
    ['Function.prototype.toString', Function.prototype, 'toString'],
    ['RegExp.prototype.test', RegExp.prototype, 'test']
  ])('refuses to load the guard when %s is an accessor', (_, owner, key) => {
    const failure = whileAccessor(owner, key, () => loadFailure(GUARD))

    expect(failure).toBeInstanceOf(TypeError)
    expect((failure as Error).message).toBe(`${key} is not an own data property`)
  })

  /**
   * Scenario: a module that takes a built-in the guard does not take loads while that built-in is
   * an accessor; the guard alone is loaded the same way.
   * Expectation: the guard loads, and the module throws a `TypeError` that names the built-in, so
   * the throw is the module's own.
   */
  it.each([
    ['../utils/bounded-wait', 'Promise.prototype.then', Promise.prototype, 'then'],
    ['../services/worker-registry.service', 'Date.now', Date, 'now'],
    [
      '../services/processor-discovery.service',
      'Object.prototype.isPrototypeOf',
      Object.prototype,
      'isPrototypeOf'
    ]
  ])('refuses to load %s when %s is an accessor', (path, _, owner, key) => {
    const [guard, failure] = whileAccessor(owner, key, () => [
      loadFailure(GUARD),
      loadFailure(path)
    ])

    expect(guard).toBeUndefined()
    expect(failure).toBeInstanceOf(TypeError)
    expect((failure as Error).message).toBe(`${key} is not an own data property`)
  })
})
