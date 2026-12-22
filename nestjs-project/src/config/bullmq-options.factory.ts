import type { ConfigType } from '@nestjs/config';
import type { BullRootModuleOptions } from '@nestjs/bullmq';
import queueConfig from './queue.config';

/** BullMQ root options for producers (API): Redis reached by its Compose service name. */
export function bullmqProducerOptions(
  config: ConfigType<typeof queueConfig>,
): BullRootModuleOptions {
  return { connection: { host: config.host, port: config.port } };
}

/**
 * BullMQ root options for the worker process: blocking commands must not be
 * cut by ioredis retries, so `maxRetriesPerRequest` is disabled.
 */
export function bullmqWorkerOptions(
  config: ConfigType<typeof queueConfig>,
): BullRootModuleOptions {
  return {
    connection: {
      host: config.host,
      port: config.port,
      maxRetriesPerRequest: null,
    },
  };
}
