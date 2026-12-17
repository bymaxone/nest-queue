#!/usr/bin/env node
// @ts-check
import { readFileSync } from 'node:fs'
import { brotliCompressSync } from 'node:zlib'

/**
 * Brotli-compressed bundle budgets in bytes, measured on the bundles after
 * `scripts/strip-bundle-comments.mjs`. The server entry carries the full NestJS module surface; the
 * observability entry is the optional metrics, readiness and tracing adapters, which import the main
 * entry and bundle none of it; the admin entry is the inspection and action services, which imports the
 * main entry for its services and errors; the shared entry is types and constants only.
 *
 * Every budget except the shared ESM one is the measured brotli size plus a margin of 30 B. It is set
 * from what was built and raised only after the next measurement, never ahead of it. The shared ESM
 * bundle keeps about 5% headroom. The package is ESM-only, so each entry has one bundle; `require()`
 * loads that same file.
 *
 * Measured on 2026-12-17: server 27,326 B; admin 9,896 B; observability 1,732 B; shared 480 B.
 */
const BUDGETS = {
  'dist/server/index.mjs': 27_356, // +37 B: per-step liveness in bounded
  'dist/admin/index.mjs': 9_926,
  'dist/observability/index.mjs': 1_762,
  'dist/shared/index.mjs': 504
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
