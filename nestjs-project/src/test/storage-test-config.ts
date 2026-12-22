import type { ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';

/**
 * Storage config for tests running inside the Compose network: presigned URLs
 * must be signed for the internal endpoint (`http://minio:9000`), because the
 * public endpoint (`localhost:9000`) is only reachable from the host machine.
 */
export function storageTestConfig(
  overrides: Partial<ConfigType<typeof storageConfig>> = {},
): ConfigType<typeof storageConfig> {
  const base = storageConfig();
  return { ...base, publicEndpoint: base.endpoint, ...overrides };
}
