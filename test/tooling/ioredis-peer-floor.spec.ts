/**
 * @fileoverview Pins the `ioredis` floor. On `ioredis` 6.0.0 with `bullmq` 6.0.7 to 6.3.2, a worker
 * that loses a Redis which refuses connections processes no job again and its `close()` never
 * returns. The peer floor job installs `bullmq` 6.0.0, outside that range, so the outage test
 * passes there whatever the `ioredis` floor says.
 * @layer repository tooling, tests
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const manifest = JSON.parse(
  readFileSync(resolve(__dirname, '..', '..', 'package.json'), 'utf8')
) as {
  peerDependencies: { ioredis: string }
  devDependencies: { ioredis: string }
}

describe('the ioredis range', () => {
  it.each([
    ['the peer range', manifest.peerDependencies],
    ['the development range', manifest.devDependencies]
  ])('%s starts at 6.1.1', (_, ranges) => {
    expect(ranges.ioredis).toBe('^6.1.1')
  })
})
