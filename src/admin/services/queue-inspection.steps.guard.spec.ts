/**
 * @fileoverview Guard for the rule that every Redis read the inspection service makes goes through
 * the step of its call, so a read that answers late starts no read after it for a caller that was
 * already answered. A read made outside a step is a defect the behaviour specs cannot name in
 * advance, so the source is scanned instead.
 * @layer admin/services
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The service source with its comments removed. */
function sourceWithoutComments(): string {
  return readFileSync(join(__dirname, 'queue-inspection.service.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

/** A read of Redis: a `QueueService` call that is not the in-memory cache, or a job's state. */
const READ = /(?:this\.queues\.(?!getCachedQueues\b)\w+|\bjob\.getState)\(/g

describe('every Redis read of the inspection service', () => {
  it('is started by a step', () => {
    const source = sourceWithoutComments()
    const reads = [...source.matchAll(READ)]

    const outside = reads.filter((read) => !/\bstep\(\(\) =>\s*$/.test(source.slice(0, read.index)))

    expect(reads.length).toBeGreaterThanOrEqual(8)
    expect(outside.map((read) => read[0])).toStrictEqual([])
  })
})
