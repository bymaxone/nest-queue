/**
 * @fileoverview Sandboxed processor fixture that is slow to LOAD: it blocks for `LOAD_MS`
 * milliseconds while its file is first required, then writes `job.data.marker`. It is
 * how a test holds a sandboxed worker in the state where the child or thread has the job but has
 * not yet loaded the processor.
 * @layer test/e2e/fixtures
 */
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.LOAD_MS ?? 0))
module.exports = (job) => {
  process.getBuiltinModule('node:fs').writeFileSync(job.data.marker, 'ran')
  return Promise.resolve('sandboxed')
}
