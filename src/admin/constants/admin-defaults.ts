/**
 * @fileoverview The defaults and bounds of the administration options, and the limits the
 * inspection service applies that are not options.
 * @layer admin/constants
 */

/** Default of `maxPayloadKeys`. */
export const DEFAULT_MAX_PAYLOAD_KEYS = 50

/** Highest `maxPayloadKeys`. */
export const MAX_PAYLOAD_KEYS_CEILING = 200

/** Default of `maxPageSize`. */
export const DEFAULT_MAX_PAGE_SIZE = 100

/** Highest `maxPageSize`; also the widest window BullMQ is asked for in one read. */
export const MAX_PAGE_SIZE_CEILING = 1000

/** Default of `maxBulkSize`. */
export const DEFAULT_MAX_BULK_SIZE = 1000

/** Highest `maxBulkSize`. */
export const MAX_BULK_SIZE_CEILING = 10_000

/** Default of `defaultPageSize`. */
export const DEFAULT_PAGE_SIZE = 25

/** Default of `maxFieldLength`. */
export const DEFAULT_MAX_FIELD_LENGTH = 2000

/** Highest `maxFieldLength`. */
export const MAX_FIELD_LENGTH_CEILING = 100_000

/** Default of `maxStackFrames`. */
export const DEFAULT_MAX_STACK_FRAMES = 50

/** Highest `maxStackFrames`. */
export const MAX_STACK_FRAMES_CEILING = 1000

/** Default of `maxStackTraces`. */
export const DEFAULT_MAX_STACK_TRACES = 3

/** Highest `maxStackTraces`. */
export const MAX_STACK_TRACES_CEILING = 20

/** Highest `timeoutMs`, the largest delay a timer accepts. */
export const MAX_TIMEOUT_MS = 2_147_483_647

/** The deepest a cursor may reach into a list. A larger offset is refused, never clamped. */
export const MAX_OFFSET = 10_000

/** Characters of one payload key name that are reported. */
export const MAX_KEY_NAME_LENGTH = 64

/** Queues read at once by `listQueues`. */
export const QUEUE_READ_CONCURRENCY = 4

/** Most finished jobs of each kind read to find the last run of a scheduler. */
export const SCHEDULER_SCAN_WINDOW = 100

/** Longest job id `getJob` accepts. */
export const MAX_JOB_ID_LENGTH = 255
