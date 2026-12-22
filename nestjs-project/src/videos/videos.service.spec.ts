import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.constants';
import { VideosService } from './videos.service';

describe('VideosService', () => {
  const ownerId = 'owner-id';
  const draft = {
    id: 'video-id',
    slug: 'AbCdEfGhIjK',
    title: 'Clip',
    status: VideoStatus.DRAFT,
    storage_key: 'videos/video-id/original',
    upload_id: 'upload-id',
    file_size_bytes: 1024,
    channel: { user_id: ownerId },
  } as unknown as Video;

  let service: VideosService;
  let videoRepository: { findOne: jest.Mock; update: jest.Mock };
  let queue: { add: jest.Mock };

  beforeEach(async () => {
    videoRepository = {
      findOne: jest.fn().mockResolvedValue({ ...draft }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    queue = { add: jest.fn() };
    const storage = {
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      findObjectSize: jest.fn().mockResolvedValue(1024),
    };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: DataSource, useValue: {} },
        { provide: ChannelsService, useValue: {} },
        { provide: StorageService, useValue: storage },
        { provide: storageConfig.KEY, useValue: {} },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  describe('completeUpload', () => {
    it('should publish the job only after moving the video to processing', async () => {
      await service.completeUpload(ownerId, draft.id, [
        { partNumber: 1, etag: '"etag"' },
      ]);

      expect(videoRepository.update).toHaveBeenCalledWith(
        { id: draft.id, status: VideoStatus.DRAFT },
        { status: VideoStatus.PROCESSING, upload_id: null },
      );
      expect(videoRepository.update.mock.invocationCallOrder[0]).toBeLessThan(
        queue.add.mock.invocationCallOrder[0],
      );
      expect(queue.add).toHaveBeenCalledWith(
        'process-video',
        { videoId: draft.id },
        expect.objectContaining({ jobId: draft.id, attempts: 3 }),
      );
    });

    it('should revert the video to draft with its upload id and rethrow when enqueueing fails', async () => {
      const failure = new Error('Redis unavailable');
      queue.add.mockRejectedValueOnce(failure);

      await expect(
        service.completeUpload(ownerId, draft.id, [
          { partNumber: 1, etag: '"etag"' },
        ]),
      ).rejects.toBe(failure);

      expect(videoRepository.update).toHaveBeenLastCalledWith(draft.id, {
        status: VideoStatus.DRAFT,
        upload_id: 'upload-id',
      });
    });
  });
});
