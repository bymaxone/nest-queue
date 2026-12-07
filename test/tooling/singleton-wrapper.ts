/**
 * @fileoverview A stand-in for the record Nest keeps of a singleton provider, for tests that drive
 * discovery without a module.
 * @layer test/tooling
 */

import type { InstanceWrapper } from '@nestjs/core/injector/instance-wrapper'

/**
 * The wrapper of a singleton provider holding `instance`.
 *
 * @example
 * const discovery = { getProviders: () => [singletonWrapper(new EmailProcessor())] }
 */
export function singletonWrapper(instance: unknown): InstanceWrapper {
  return {
    instance,
    isTransient: false,
    isDependencyTreeStatic: (): boolean => true
  } as unknown as InstanceWrapper
}
