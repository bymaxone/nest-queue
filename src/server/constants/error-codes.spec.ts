/**
 * @fileoverview Unit tests for the default error message of each error code.
 * @layer server/constants
 */

import { QUEUE_ERROR_MESSAGES } from './error-codes'

describe('QUEUE_ERROR_MESSAGES', () => {
  // The messages reach clients in error responses. The table is written out with literal codes: one
  // built from the exported constants would change together with them.
  it('maps every error code to its default message', () => {
    expect(QUEUE_ERROR_MESSAGES).toStrictEqual({
      'queue.connection_invalid': 'Invalid Redis connection configuration',
      'queue.connection_requires_null_retries':
        'Worker connection must have maxRetriesPerRequest=null',
      'queue.connection_timeout': 'Redis connection timeout',
      'queue.queue_not_found': 'Queue not found',
      'queue.job_not_found': 'Job not found',
      'queue.invalid_job_data': 'Invalid job data',
      'queue.invalid_repeat_options': 'Invalid repeat options',
      'queue.duplicate_processor': 'Multiple processor decorators target the same queue',
      'queue.flow_disabled': 'Flow support is disabled',
      'queue.metrics_disabled': 'Metrics support is disabled',
      'queue.shutdown_timeout_exceeded': 'Shutdown timeout exceeded',
      'queue.bulk_enqueue_failed': 'Bulk enqueue failed',
      'queue.worker_registration_failed': 'Failed to register worker',
      'queue.invalid_options': 'Invalid options',
      'queue.invalid_job_id': 'Invalid job id',
      'queue.storage_full': 'Redis is out of memory',
      'queue.invalid_query': 'Invalid query',
      'queue.limit_exceeded': 'Limit exceeded',
      'queue.invalid_job_state': 'Job is not in a state this action accepts',
      'queue.queue_not_actionable': 'Queue does not allow actions',
      'queue.audit_actor_required': 'An actor is required',
      'queue.admin_actions_disabled': 'Administration actions need an audit sink',
      'queue.admin_timeout_too_short': 'The admin timeout is below the enqueue timeout'
    })
  })
})
