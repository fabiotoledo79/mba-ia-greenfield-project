import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DataSource } from 'typeorm';
import type { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VIDEO_STORAGE_KEYS } from '../videos/videos.constants';
import type { ChannelOwner } from './videos-test-fixtures';

export const SAMPLE_VIDEO_PATH = join(
  __dirname,
  '../../test/fixtures/sample.mp4',
);

/** Persists a `processing` video whose original holds `content` (default: the sample video). */
export async function createProcessingVideo(
  dataSource: DataSource,
  storage: StorageService,
  owner: ChannelOwner,
  content: Buffer | null = readFileSync(SAMPLE_VIDEO_PATH),
): Promise<Video> {
  const id = randomUUID();
  const storageKey = VIDEO_STORAGE_KEYS.original(id);
  if (content) {
    await storage.putObject(storageKey, content, 'video/mp4');
  }
  return dataSource.getRepository(Video).save({
    id,
    channel_id: owner.channel.id,
    slug: randomUUID().replace(/-/g, '').slice(0, 11),
    title: 'Sample',
    status: VideoStatus.PROCESSING,
    original_file_name: 'sample.mp4',
    content_type: 'video/mp4',
    file_size_bytes: content?.length ?? 1,
    storage_key: storageKey,
    upload_id: null,
  });
}
