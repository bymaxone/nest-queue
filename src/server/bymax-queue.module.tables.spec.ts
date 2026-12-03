/**
 * @fileoverview Pins the fields Nest reads from the options of an asynchronous registration, as a literal
 * copy.
 * @layer server
 */

import { REGISTRATION_FIELDS } from './bymax-queue.module'

describe('the fields of an asynchronous registration', () => {
  it('names the six fields Nest reads', () => {
    expect(REGISTRATION_FIELDS).toStrictEqual([
      'imports',
      'inject',
      'provideInjectionTokensFrom',
      'useClass',
      'useExisting',
      'useFactory'
    ])
  })
})
