import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UnrecoverableError } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { storageTestConfig } from '../test/storage-test-config';
import {
  createProcessingVideo,
  deleteStoredVideoObjects,
} from '../test/video-processing-fixtures';
import {
  createChannelOwner,
  type ChannelOwner,
} from '../test/videos-test-fixtures';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { FfmpegService } from './ffmpeg.service';
import { VideoProcessingService } from './video-processing.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessingService (integration, DB + MinIO + FFmpeg)', () => {
  let module: TestingModule;
  let service: VideoProcessingService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let owner: ChannelOwner;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
      ],
      providers: [
        VideoProcessingService,
        FfmpegService,
        StorageService,
        { provide: storageConfig.KEY, useValue: storageTestConfig() },
      ],
    }).compile();
    await module.init();
    service = module.get(VideoProcessingService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await deleteStoredVideoObjects(dataSource, storage);
    await module.close();
  });

  beforeEach(async () => {
    await deleteStoredVideoObjects(dataSource, storage);
    await cleanAllTables(dataSource);
    owner = await createChannelOwner(dataSource);
  });

  it('should persist metadata and thumbnail and move the video to ready', async () => {
    const video = await createProcessingVideo(dataSource, storage, owner);

    await service.process(video.id, false);

    const processed = await videoRepository.findOneByOrFail({ id: video.id });
    expect(processed.status).toBe(VideoStatus.READY);
    expect(processed.duration_seconds).toBeCloseTo(2, 1);
    expect(processed.metadata).toMatchObject({
      width: 1920,
      height: 1080,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
    expect(processed.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
    expect(
      await storage.findObjectSize(processed.thumbnail_key as string),
    ).toBeGreaterThan(0);
  });

  it('should ignore a video that is not processing', async () => {
    const video = await createProcessingVideo(dataSource, storage, owner);
    await videoRepository.update(video.id, { status: VideoStatus.READY });

    await service.process(video.id, false);

    const unchanged = await videoRepository.findOneByOrFail({ id: video.id });
    expect(unchanged.status).toBe(VideoStatus.READY);
    expect(unchanged.thumbnail_key).toBeNull();
  });

  it('should mark a non-video file as failed and stop retrying', async () => {
    const video = await createProcessingVideo(
      dataSource,
      storage,
      owner,
      Buffer.from('not a video at all '.repeat(50)),
    );

    await expect(service.process(video.id, false)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );

    const failed = await videoRepository.findOneByOrFail({ id: video.id });
    expect(failed.status).toBe(VideoStatus.FAILED);
    expect(failed.failure_reason).toEqual(expect.any(String));
  });

  it('should keep the video processing after a transient failure that is not the final attempt', async () => {
    // No object stored: ffprobe gets a 404 from the storage (retryable error).
    const video = await createProcessingVideo(dataSource, storage, owner, null);

    await expect(service.process(video.id, false)).rejects.not.toBeInstanceOf(
      UnrecoverableError,
    );

    const pending = await videoRepository.findOneByOrFail({ id: video.id });
    expect(pending.status).toBe(VideoStatus.PROCESSING);
  });

  it('should mark the video failed with the reason on the final attempt', async () => {
    const video = await createProcessingVideo(dataSource, storage, owner, null);

    await expect(service.process(video.id, true)).rejects.toThrow();

    const failed = await videoRepository.findOneByOrFail({ id: video.id });
    expect(failed.status).toBe(VideoStatus.FAILED);
    expect(failed.failure_reason).toEqual(expect.any(String));
  });
});
