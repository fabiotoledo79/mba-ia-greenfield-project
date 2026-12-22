import type { BullRootModuleOptions } from '@nestjs/bullmq';
import { bullmqProducerOptions } from '../config/bullmq-options.factory';
import queueConfig from '../config/queue.config';

/**
 * Tests share Redis with the running `video-worker` container. A dedicated key
 * prefix keeps test jobs out of the worker's queue (default prefix `bull`).
 */
export const TEST_QUEUE_PREFIX = 'bull-test';

export function queueTestOptions(): BullRootModuleOptions {
  return { ...bullmqProducerOptions(queueConfig()), prefix: TEST_QUEUE_PREFIX };
}
