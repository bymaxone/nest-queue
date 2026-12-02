/**
 * @fileoverview Pins the tables the options snapshot is read through. Each is a literal copy: a table
 * that is read from the module moves with it, and a key dropped from one would be left out of every
 * snapshot with no test failing.
 * @layer server/config
 */

import {
  FLOWS_FLAGS,
  FLOWS_KEYS,
  JOB_OPTION_TABLE,
  METRICS_FLAGS,
  METRICS_KEYS,
  SHUTDOWN_FLAGS,
  SHUTDOWN_KEYS,
  TOP_LEVEL_FLAGS,
  TOP_LEVEL_KEYS
} from './snapshot-options'

describe('the tables an options snapshot is read through', () => {
  it('names every option of one job', () => {
    expect(JOB_OPTION_TABLE).toStrictEqual({
      timestamp: true,
      priority: true,
      delay: true,
      attempts: true,
      backoff: true,
      lifo: true,
      removeOnComplete: true,
      removeOnFail: true,
      keepLogs: true,
      stackTraceLimit: true,
      sizeLimit: true,
      repeatJobKey: true,
      jobId: true,
      parent: true,
      prevMillis: true,
      deduplication: true,
      failParentOnFailure: true,
      continueParentOnFailure: true,
      ignoreDependencyOnFailure: true,
      removeDependencyOnFailure: true,
      telemetry: true
    })
  })

  it('names the keys of the module options, in the order they are read', () => {
    expect(TOP_LEVEL_KEYS).toStrictEqual([
      'connection',
      'defaultJobOptions',
      'prefix',
      'queueOptions',
      'flows',
      'metrics',
      'telemetry',
      'shutdown',
      'isGlobal',
      'connectionReadyTimeoutMs',
      'commandTimeoutMs',
      'enqueueTimeoutMs'
    ])
  })

  it('names the keys of the flows, metrics and shutdown groups', () => {
    expect(FLOWS_KEYS).toStrictEqual(['enabled'])
    expect(METRICS_KEYS).toStrictEqual(['enabled', 'cacheTtlMs', 'collectTimeoutMs'])
    expect(SHUTDOWN_KEYS).toStrictEqual(['drainTimeoutMs', 'drainOnShutdown'])
  })

  it('names the options that switch a behaviour on or off', () => {
    expect(TOP_LEVEL_FLAGS).toStrictEqual(['isGlobal'])
    expect(FLOWS_FLAGS).toStrictEqual(['enabled'])
    expect(METRICS_FLAGS).toStrictEqual(['enabled'])
    expect(SHUTDOWN_FLAGS).toStrictEqual(['drainOnShutdown'])
  })
})
