/**
 * @fileoverview Unit tests for the validation of the administration options at wiring.
 * @layer admin/config
 */

import type { QueueException } from '@bymax-one/nest-queue'
import type { BymaxQueueAdminModuleOptions } from '../interfaces/admin-module-options.interface'
import { resolveAdminOptions } from './resolve-admin-options'

const queues = [{ name: 'email', label: 'E-mail' }]

/** A valid declaration followed by one missing element, as `[declaration, ,]` would be. */
function withTrailingHole(): unknown[] {
  const list: unknown[] = [{ name: 'a', label: 'A' }]
  list.length = 2
  return list
}

/** A hole after a valid declaration, on a list whose own iterator yields only the valid one. */
function withIteratorHidingTheHole(): unknown[] {
  const list = withTrailingHole()
  Object.defineProperty(list, Symbol.iterator, {
    value: function* (this: unknown[]) {
      yield this[0]
    }
  })
  return list
}

/** The code, status and reason a rejected wiring carries. */
function refusal(options: unknown): { code: string; status: number; reason: string } {
  try {
    resolveAdminOptions(options as BymaxQueueAdminModuleOptions)
  } catch (err) {
    const exception = err as QueueException
    const { error } = exception.getResponse() as {
      error: { code: string; details: { reason: string } }
    }
    return { code: error.code, status: exception.getStatus(), reason: error.details.reason }
  }
  throw new Error('no refusal')
}

describe('resolveAdminOptions', () => {
  it('applies every default', () => {
    expect(resolveAdminOptions({ queues })).toStrictEqual({
      queues: [{ name: 'email', label: 'E-mail', isActionable: false }],
      maxPayloadKeys: 50,
      maxPageSize: 100,
      defaultPageSize: 25,
      maxBulkSize: 1000,
      maxFieldLength: 2000,
      maxStackFrames: 50,
      maxStackTraces: 3,
      timeoutMs: undefined,
      audit: undefined,
      isGlobal: false
    })
  })

  it('keeps every value that was given', () => {
    const given = {
      queues: [{ name: 'email', label: 'E-mail', isActionable: false }],
      maxPayloadKeys: 0,
      maxPageSize: 1000,
      defaultPageSize: 10,
      maxBulkSize: 10_000,
      maxFieldLength: 100,
      maxStackFrames: 5,
      maxStackTraces: 0,
      timeoutMs: 3000,
      audit: { record: jest.fn() },
      isGlobal: true
    }

    expect(resolveAdminOptions(given)).toStrictEqual(given)
  })

  it('lowers the default page size to a small ceiling', () => {
    expect(resolveAdminOptions({ queues, maxPageSize: 10 }).defaultPageSize).toBe(10)
  })

  it('freezes the result and the declarations', () => {
    const resolved = resolveAdminOptions({ queues })

    expect([Object.isFrozen(resolved), Object.isFrozen(resolved.queues)]).toStrictEqual([
      true,
      true
    ])
    expect(Object.isFrozen(resolved.queues[0])).toBe(true)
  })

  it('keeps a queue read-only unless it is declared actionable', () => {
    const resolved = resolveAdminOptions({
      queues: [
        { name: 'a', label: 'A' },
        { name: 'b', label: 'B', isActionable: true },
        { name: 'c', label: 'C', isActionable: false }
      ]
    })

    expect(resolved.queues.map((q) => q.isActionable)).toStrictEqual([false, true, false])
  })

  it('does not follow the host array after wiring', () => {
    const mutable = [{ name: 'email', label: 'E-mail' }]
    const resolved = resolveAdminOptions({ queues: mutable })

    mutable.push({ name: 'late', label: 'Late' })

    expect(resolved.queues).toHaveLength(1)
  })

  it('walks exactly the length the list reported when it was read', () => {
    const declarations = ['a', 'b', 'c'].map((name) => ({ name, label: name.toUpperCase() }))
    let reads = 0
    const growing = new Proxy(declarations, {
      get(target, key, receiver): unknown {
        if (key !== 'length') return Reflect.get(target, key, receiver) as unknown
        reads += 1
        return reads
      }
    })
    expect(resolveAdminOptions({ queues: growing }).queues.map((q) => q.name)).toEqual(['a'])
  })

  it('reads no option from the prototype', () => {
    const inherited = Object.create({ maxPageSize: 5, isGlobal: true, queues: [] }) as object
    Object.assign(inherited, { queues })

    expect(resolveAdminOptions(inherited as BymaxQueueAdminModuleOptions)).toMatchObject({
      maxPageSize: 100,
      isGlobal: false
    })
  })

  it.each([
    'maxPageSize',
    'defaultPageSize',
    'maxBulkSize',
    'maxPayloadKeys',
    'maxFieldLength',
    'maxStackFrames',
    'maxStackTraces',
    'timeoutMs'
  ])('refuses a null %s instead of defaulting it', (key) => {
    expect(refusal({ queues, [key]: null })).toMatchObject({
      code: 'queue.invalid_options',
      status: 500,
      reason: expect.stringContaining(`${key} must be a whole number from`) as string
    })
  })

  it.each([
    ['options that are not an object', 'x', 'options must be an object'],
    ['options that are an array', [], 'options must be an object'],
    ['null', null, 'options must be an object'],
    ['an unknown option', { queues, maxPage: 5 }, 'options holds an unknown key'],
    ['no queues', {}, 'queues must be a non-empty array'],
    ['queues that is not an array', { queues: 'email' }, 'queues must be a non-empty array'],
    ['an empty list of queues', { queues: [] }, 'queues must be a non-empty array'],
    ['a declaration that is not an object', { queues: ['email'] }, 'queues[0] must be an object'],
    ['a list that is only holes', { queues: new Array<unknown>(1) }, 'queues[0] must be an object'],
    [
      'a hole after a valid declaration',
      { queues: withTrailingHole() },
      'queues[1] must be an object'
    ],
    [
      "a hole that the list's own iterator skips",
      { queues: withIteratorHidingTheHole() },
      'queues[1] must be an object'
    ],
    [
      'an unknown key of a declaration',
      { queues: [{ name: 'a', label: 'A', extra: 1 }] },
      'queues[0] holds an unknown key'
    ],
    [
      'an empty name',
      { queues: [{ name: ' ', label: 'A' }] },
      'queues[0].name must be a non-empty, well-formed string'
    ],
    [
      'a name that is not a string',
      { queues: [{ name: 4, label: 'A' }] },
      'queues[0].name must be a non-empty, well-formed string'
    ],
    [
      'a name with a lone surrogate',
      { queues: [{ name: 'a\ud800', label: 'A' }] },
      'queues[0].name must be a non-empty, well-formed string'
    ],
    [
      'an isActionable that is not a boolean',
      { queues: [{ name: 'a', label: 'A', isActionable: 'yes' }] },
      'queues[0].isActionable must be a boolean'
    ],
    [
      'an empty label',
      { queues: [{ name: 'a', label: '' }] },
      'queues[0].label must be a non-empty, well-formed string'
    ],
    [
      'a name declared twice',
      {
        queues: [
          { name: 'a', label: 'A' },
          { name: 'a', label: 'B' }
        ]
      },
      'queues must not declare a name twice'
    ],
    ['a non-boolean isGlobal', { queues, isGlobal: 'yes' }, 'isGlobal must be a boolean'],
    ['a null isGlobal', { queues, isGlobal: null }, 'isGlobal must be a boolean'],
    [
      'a null isActionable',
      { queues: [{ name: 'a', label: 'A', isActionable: null }] },
      'queues[0].isActionable must be a boolean'
    ]
  ])('refuses %s at wiring', (_name, options, reason) => {
    expect(refusal(options)).toStrictEqual({
      code: 'queue.invalid_options',
      status: 500,
      reason: `BymaxQueueAdminModule: ${reason}`
    })
  })

  it.each([
    ['maxPayloadKeys', -1, 0, 200],
    ['maxPayloadKeys', 201, 0, 200],
    ['maxPageSize', 0, 1, 1000],
    ['maxPageSize', 1001, 1, 1000],
    ['defaultPageSize', 101, 1, 100],
    ['maxBulkSize', 0, 1, 10_000],
    ['maxBulkSize', 10_001, 1, 10_000],
    ['maxFieldLength', 100_001, 1, 100_000],
    ['maxStackFrames', 0, 1, 1000],
    ['maxStackTraces', 21, 0, 20],
    ['timeoutMs', 0, 1, 2_147_483_647],
    ['timeoutMs', 2_147_483_648, 1, 2_147_483_647],
    ['maxPageSize', 1.5, 1, 1000],
    ['maxPageSize', '10', 1, 1000]
  ])('refuses %s of %p, which is outside %d to %d', (key, value, min, max) => {
    expect(refusal({ queues, [key]: value }).reason).toBe(
      `BymaxQueueAdminModule: ${key} must be a whole number from ${String(min)} to ${String(max)}`
    )
  })
})

describe('the audit option', () => {
  it.each([null, 'sink', 42, [], {}, { record: 'no' }])('refuses %p as a sink', (audit) => {
    expect(refusal({ queues, audit }).reason).toBe(
      'BymaxQueueAdminModule: audit must be an object with a record function'
    )
  })

  it('accepts a class instance whose record is on its prototype', () => {
    class Sink {
      record(): void {
        return undefined
      }
    }
    const audit = new Sink()

    expect(resolveAdminOptions({ queues, audit }).audit).toBe(audit)
  })
})
