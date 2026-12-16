/**
 * @fileoverview Unit tests for the administration module's registration: validation at wiring,
 * the global flag, and a real Nest container resolving the service.
 * @layer admin
 */

import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  ConnectionResolver,
  QueueException,
  QueueService,
  WorkerRegistry
} from '@bymax-one/nest-queue'
import { BYMAX_QUEUE_RESOLVED_OPTIONS } from '@bymax-one/nest-queue'
import { BYMAX_QUEUE_ADMIN_OPTIONS } from './bymax-queue-admin.constants'
import { BymaxQueueAdminModule } from './bymax-queue-admin.module'
import { QueueActionsService } from './services/queue-actions.service'
import { QueueInspectionService } from './services/queue-inspection.service'

const queues = [{ name: 'email', label: 'E-mail' }]

/** A stand-in for the module the host registers, providing what the service injects. */
@Global()
@Module({
  providers: [
    { provide: QueueService, useValue: {} },
    {
      provide: WorkerRegistry,
      useValue: { getAll: (): Map<string, never> => new Map<string, never>() }
    },
    { provide: ConnectionResolver, useValue: { getMode: (): string => 'mode-a-byo' } },
    {
      provide: BYMAX_QUEUE_RESOLVED_OPTIONS,
      useValue: {
        prefix: 'bull',
        defaultJobOptions: {},
        flows: { enabled: false },
        metrics: { enabled: false },
        enqueueTimeoutMs: 1000
      }
    },
    { provide: 'SOURCE', useValue: queues }
  ],
  exports: [
    QueueService,
    WorkerRegistry,
    ConnectionResolver,
    BYMAX_QUEUE_RESOLVED_OPTIONS,
    'SOURCE'
  ]
})
class HostModule {}

describe('BymaxQueueAdminModule.forRoot', () => {
  it('is not global by default and exports the service', () => {
    const module = BymaxQueueAdminModule.forRoot({ queues })

    expect(module.global).toBe(false)
    expect(module.exports).toStrictEqual([QueueInspectionService, QueueActionsService])
  })

  it('is global when asked', () => {
    expect(BymaxQueueAdminModule.forRoot({ queues, isGlobal: true }).global).toBe(true)
  })

  it('refuses malformed options at wiring', () => {
    expect(() => BymaxQueueAdminModule.forRoot({ queues: [] })).toThrow(QueueException)
  })

  it('refuses a queue list with a hole as a QueueException, not a TypeError', () => {
    const sparse = new Array<unknown>(1) as typeof queues

    expect(() => BymaxQueueAdminModule.forRoot({ queues: sparse })).toThrow(QueueException)
  })

  it('resolves the service in a container', async () => {
    const container = await Test.createTestingModule({
      imports: [HostModule, BymaxQueueAdminModule.forRoot({ queues })]
    }).compile()

    expect(container.get(QueueInspectionService).describeConfig().queues).toStrictEqual(
      queues.map((queue) => ({ ...queue, isActionable: false }))
    )
    expect(container.get(BYMAX_QUEUE_ADMIN_OPTIONS)).toMatchObject({ maxPageSize: 100 })
  })
})

/** The reason a refused registration carries. */
function reasonOf(register: () => unknown): string {
  try {
    register()
  } catch (err) {
    const { error } = (err as QueueException).getResponse() as {
      error: { details: { reason: string } }
    }
    return error.details.reason
  }
  throw new Error('no refusal')
}

describe('BymaxQueueAdminModule.forRootAsync', () => {
  it('is not global by default', () => {
    const module = BymaxQueueAdminModule.forRootAsync({ useFactory: () => ({ queues }) })

    expect([module.global, module.imports]).toStrictEqual([false, []])
  })

  it('takes the imports and the global flag it was given', () => {
    const module = BymaxQueueAdminModule.forRootAsync({
      imports: [HostModule],
      isGlobal: true,
      useFactory: () => ({ queues })
    })

    expect([module.global, module.imports]).toStrictEqual([true, [HostModule]])
  })

  it.each([
    ['null', null],
    ['a string', 'false'],
    ['a number', 0]
  ])('refuses an isGlobal that is %s before the container is built', (_name, isGlobal) => {
    const register = (): unknown =>
      BymaxQueueAdminModule.forRootAsync({
        isGlobal: isGlobal as unknown as boolean,
        useFactory: () => ({ queues })
      })

    expect(register).toThrow(QueueException)
    expect(reasonOf(register)).toBe('BymaxQueueAdminModule: isGlobal must be a boolean')
  })

  it('builds the options from what the factory injects', async () => {
    const container = await Test.createTestingModule({
      imports: [
        HostModule,
        BymaxQueueAdminModule.forRootAsync({
          inject: ['SOURCE'],
          useFactory: (source: typeof queues) => Promise.resolve({ queues: source, maxPageSize: 7 })
        })
      ]
    }).compile()

    expect(container.get(QueueInspectionService).describeConfig().maxPageSize).toBe(7)
  })

  it('refuses malformed factory options when the container is built', async () => {
    const build = Test.createTestingModule({
      imports: [
        HostModule,
        BymaxQueueAdminModule.forRootAsync({ useFactory: () => ({ queues: [] }) })
      ]
    }).compile()

    await expect(build).rejects.toMatchObject({ status: 500 })
  })

  it('refuses a factory queue list with a hole as a QueueException', async () => {
    const sparse = new Array<unknown>(1) as typeof queues
    const build = Test.createTestingModule({
      imports: [
        HostModule,
        BymaxQueueAdminModule.forRootAsync({ useFactory: () => ({ queues: sparse }) })
      ]
    }).compile()

    await expect(build).rejects.toBeInstanceOf(QueueException)
  })
})
