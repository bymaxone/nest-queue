/**
 * @fileoverview Sandboxed processor fixture: waits `job.data.ms`, and reports progress every
 * `job.data.progressMs` while it waits when that is set, then writes `job.data.marker` when that is
 * set, which is how a test sees that the job's code ran to the end.
 * @layer test/e2e/fixtures
 */
module.exports = async (job) => {
  const { ms, progressMs, marker } = job.data
  let beats = 0
  const beat = progressMs
    ? setInterval(() => void job.updateProgress(++beats), progressMs)
    : undefined
  await new Promise((resolve) => setTimeout(resolve, ms))
  clearInterval(beat)
  if (marker) process.getBuiltinModule('node:fs').writeFileSync(marker, 'ran')
  return 'sandboxed'
}
