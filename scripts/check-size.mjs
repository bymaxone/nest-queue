#!/usr/bin/env node
// @ts-check
import { readFileSync } from 'node:fs'
import { brotliCompressSync } from 'node:zlib'

/**
 * Brotli-compressed bundle budgets in bytes, measured on the bundles after
 * `scripts/strip-bundle-comments.mjs`. The server entry carries the full NestJS module surface; the
 * observability entry is the optional metrics, readiness and tracing adapters, which import the main
 * entry and bundle none of it; the shared entry is types and constants only.
 *
 * Every budget except the shared ESM one is the measured brotli size plus a margin of 30 B. It is set
 * from what was built and raised only after the next measurement, never ahead of it. The shared ESM
 * bundle keeps about 5% headroom. Both module formats are budgeted, since a `require` consumer gets
 * the CommonJS file and a regression in it would reach only them.
 *
 * Measured on 2026-12-02: server 24,946 B (ESM) and 25,024 B (CommonJS); observability 1,727 B
 * and 1,736 B; shared 417 B and 429 B. The two server lines were lowered to those sizes plus 30 B
 * once the survivors of the mutation run were removed from the source, which made the bundle
 * smaller than the sizes the previous lines were set from.
 */
const BUDGETS = {
  'dist/server/index.mjs': 24_976,
  'dist/observability/index.mjs': 1_757,
  'dist/shared/index.mjs': 440,
  'dist/server/index.cjs': 25_054,
  'dist/observability/index.cjs': 1_766,
  'dist/shared/index.cjs': 459
}

let failed = false

for (const [file, budget] of Object.entries(BUDGETS)) {
  let raw
  try {
    raw = readFileSync(file)
  } catch {
    console.error(`✖ ${file} — missing (run "pnpm build" first)`)
    failed = true
    continue
  }

  const size = brotliCompressSync(raw).length
  const status = size <= budget ? '✔' : '✖'
  const verdict = size <= budget ? 'within budget' : 'OVER BUDGET'
  console.log(`${status} ${file} — ${size} B brotli / ${budget} B budget (${verdict})`)
  if (size > budget) failed = true
}

if (failed) {
  console.error('Bundle size budget exceeded.')
  process.exit(1)
}

console.log('All bundles within budget.')
