/**
 * @fileoverview A scan that no shipped source reads the global `Promise` binding: a static call on it,
 * a construction from it or a reference to it builds or resolves through whatever a host put there
 * after load. The library builds its promises from the intrinsic constructor and joins them through
 * owned awaits; the type `Promise<T>` is not a read and is not counted.
 * @layer server/connection
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

/** The root of the shipped sources. */
const SOURCE_ROOT = resolve(__dirname, '..', '..')

/** Every shipped source file under `src`: no spec, no type test, no declaration. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return entry.name.endsWith('.ts') && !/\.(spec|test-d|d)\.ts$/.test(entry.name) ? [path] : []
  })
}

/**
 * A comment, a string or a template literal. One pass over the source takes whichever starts first,
 * so a `//` or a `/*` inside a literal is part of the literal and opens no comment.
 */
const LEXEME = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|(["'])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\[\s\S]|[^`\\])*`/g

/** The code of `source` without comments, and with every string and template literal emptied. */
function codeOf(source: string): string {
  return source.replace(LEXEME, (lexeme) => (lexeme.startsWith('/') ? '' : '""'))
}

/**
 * How many times `source` reads the binding: `Promise` as a value, which is either not followed by a
 * type argument or is constructed with one (`new Promise<T>(...)`).
 */
function bindingReads(source: string): number {
  const code = codeOf(source)
  const values = code.matchAll(/(?<![\w$])Promise(?![\w$])(?!\s*<)/g)
  const typedConstructions = code.matchAll(/(?<![\w$])new\s+Promise\s*</g)
  return [...values].length + [...typedConstructions].length
}

describe('the global Promise binding in the shipped sources', () => {
  it('is read nowhere', () => {
    const readers = sources(SOURCE_ROOT).flatMap((file) => {
      const reads = bindingReads(readFileSync(file, 'utf8'))
      return reads > 0 ? [`${relative(SOURCE_ROOT, file)}: ${String(reads)}`] : []
    })

    expect(readers).toEqual([])
  })
})

describe('the binding scan can fail', () => {
  it.each([
    ['a static call', 'void Promise.resolve(value).catch(report)'],
    ['a join', 'return Promise.all(reads)'],
    ['a construction', 'const ready = new Promise<void>((done) => done())'],
    ['a reference', 'const Built = Promise'],
    ['a read off the global object', 'const Built = globalThis.Promise']
  ])('finds %s', (_, source) => {
    expect(bindingReads(source)).toBe(1)
  })

  it('ignores the type, the intrinsic constructor, a comment and a string', () => {
    const source = [
      'async function run(): Promise<void> {',
      '  // Promise.all(reads) would read the binding',
      "  const name = 'Promise'",
      '  await new NativePromise<void>((done) => done())',
      '}'
    ].join('\n')

    expect(bindingReads(source)).toBe(0)
  })

  it.each([
    ['a template that holds //', ['const x = `redis://${url}`', 'const Built = Promise', '`z`']],
    ['a string that holds /*', ["const x = '/*'", 'const Built = Promise', "'*/'"]]
  ])('finds a read after %s', (_, lines) => {
    expect(bindingReads(lines.join('\n'))).toBe(1)
  })

  it('empties a literal that holds an escaped quote', () => {
    expect(bindingReads("const a = 'x\\'Promise'")).toBe(0)
    expect(bindingReads('const a = "x\\"Promise"')).toBe(0)
    expect(bindingReads('const a = `x\\`Promise`')).toBe(0)
  })

  it.each([
    ['a string', "'"],
    ['a template', '`']
  ])('reads an unterminated %s of many escapes in linear time', (_, quote) => {
    const source = `${quote}${'\\_'.repeat(30)} Promise`
    const started = performance.now()

    expect(bindingReads(source)).toBe(1)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
