import {
  getQueueToken,
  getSharedConfigToken,
} from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { bullmqWorkerOptions } from '../config/bullmq-options.factory';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { TEST_QUEUE_PREFIX } from '../test/queue-test-config';
import { storageTestConfig } from '../test/storage-test-config';
import {
  createProcessingVideo,
  deleteStoredVideoObjects,
} from '../test/video-processing-fixtures';
import { createChannelOwner } from '../test/videos-test-fixtures';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/video-processing.constants';
import { WorkerModule } from './worker.module';

async function waitForStatus(
  repository: Repository<Video>,
  id: string,
  expected: VideoStatus,
  timeoutMs = 30000,
): Promise<Video> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const video = await repository.findOneByOrFail({ id });
    if (video.status === expected) return video;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Video ${id} did not reach status ${expected}`);
}

describe('Video processing queue → worker (integration)', () => {
  let module: TestingModule;
  let queue: Queue;
  let dataSource: DataSource;
  let storage: StorageService;

  beforeAll(async () => {
    module = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(getSharedConfigToken())
      .useValue({
        ...bullmqWorkerOptions(queueConfig()),
        prefix: TEST_QUEUE_PREFIX,
      })
      .overrideProvider(storageConfig.KEY)
      .useValue(storageTestConfig())
      .compile();
    await module.init();

    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    dataSource = module.get(DataSource);
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await deleteStoredVideoObjects(dataSource, storage);
    await module.close();
  });

  beforeEach(async () => {
    await deleteStoredVideoObjects(dataSource, storage);
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  });

  it('should consume process-video from Redis and bring the video to ready', async () => {
    const owner = await createChannelOwner(dataSource);
    const video = await createProcessingVideo(dataSource, storage, owner);

    await queue.add(
      PROCESS_VIDEO_JOB,
      { videoId: video.id },
      { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: video.id },
    );

    const ready = await waitForStatus(
      dataSource.getRepository(Video),
      video.id,
      VideoStatus.READY,
    );
    expect(ready.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
    expect(ready.duration_seconds).toBeGreaterThan(0);
  }, 40000);
});
