/**
 * @fileoverview Unit tests for the text cut applied to what a job's code chose to say.
 * @layer admin/utils
 */

import { cut } from './text'

describe('cut', () => {
  it('leaves a short text as it is', () => {
    expect(cut('boom', 10)).toStrictEqual({ text: 'boom', isTruncated: false })
  })

  it('keeps a text of exactly the bound whole', () => {
    expect(cut('abcd', 4)).toStrictEqual({ text: 'abcd', isTruncated: false })
  })

  it('cuts a longer text to the bound and says so', () => {
    expect(cut('abcdef', 4)).toStrictEqual({ text: 'abcd', isTruncated: true })
  })

  it('replaces control characters with a space', () => {
    expect(cut('a\nb\u001b[31mc\u0000', 20).text).toBe('a b [31mc ')
  })

  it('does not leave half of a surrogate pair at the cut', () => {
    expect(cut('ab\u{1F600}cd', 3)).toStrictEqual({ text: 'ab', isTruncated: true })
  })

  it('keeps a whole pair when the cut falls after it', () => {
    expect(cut('a\u{1F600}cd', 3)).toStrictEqual({ text: 'a\u{1F600}', isTruncated: true })
  })

  it('cuts an empty bound to nothing', () => {
    expect(cut('abc', 0)).toStrictEqual({ text: '', isTruncated: true })
  })
})
