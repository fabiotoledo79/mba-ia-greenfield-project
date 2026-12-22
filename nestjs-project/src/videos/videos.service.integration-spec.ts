import { randomUUID } from 'node:crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  ChannelNotFoundException,
  InvalidPartNumberException,
  VideoAccessDeniedException,
  VideoNotFoundException,
  VideoUploadNotInProgressException,
} from '../common/exceptions/domain.exception';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { storageTestConfig } from '../test/storage-test-config';
import {
  createChannelOwner,
  createUserWithoutChannel,
  type ChannelOwner,
} from '../test/videos-test-fixtures';
import { User } from '../users/entities/user.entity';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import * as slugUtil from './slug.util';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const MIB = 1024 * 1024;

describe('VideosService (integration)', () => {
  let module: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let owner: ChannelOwner;

  const dto = (overrides: Partial<CreateVideoDto> = {}): CreateVideoDto => ({
    title: 'Launch day',
    fileName: 'launch.mp4',
    fileSize: 250 * MIB,
    contentType: 'video/mp4',
    ...overrides,
  });

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [queueConfig, storageConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideosModule,
      ],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(storageTestConfig())
      .compile();
    await module.init();

    service = module.get(VideosService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await cleanAllTables(dataSource);
    owner = await createChannelOwner(dataSource);
  });

  describe('createDraft', () => {
    it('should persist a draft in the owner channel with an open multipart upload', async () => {
      const created = await service.createDraft(owner.user.id, dto());

      const video = await videoRepository.findOneByOrFail({ id: created.id });
      expect(video).toMatchObject({
        channel_id: owner.channel.id,
        status: VideoStatus.DRAFT,
        title: 'Launch day',
        original_file_name: 'launch.mp4',
        content_type: 'video/mp4',
        file_size_bytes: 250 * MIB,
        storage_key: `videos/${created.id}/original`,
      });
      expect(video.upload_id).toEqual(expect.any(String));
      expect(created).toEqual({
        id: video.id,
        slug: video.slug,
        title: 'Launch day',
        status: VideoStatus.DRAFT,
        upload: { partSize: 100 * MIB, partCount: 3 },
      });

      // The upload id is a real multipart upload in MinIO: a part URL can be signed and used.
      const url = await storage.presignUploadPart(
        video.storage_key,
        video.upload_id as string,
        1,
      );
      const put = await fetch(url, {
        method: 'PUT',
        body: new Uint8Array(16),
      });
      expect(put.status).toBe(200);
      await storage.abortMultipartUpload(
        video.storage_key,
        video.upload_id as string,
      );
    });

    it('should retry with a new slug when the generated slug collides', async () => {
      const first = await service.createDraft(owner.user.id, dto());
      const spy = jest
        .spyOn(slugUtil, 'generateVideoSlug')
        .mockReturnValueOnce(first.slug)
        .mockReturnValueOnce('UniqueSlug1');

      const second = await service.createDraft(owner.user.id, dto());

      expect(spy).toHaveBeenCalledTimes(2);
      expect(second.slug).toBe('UniqueSlug1');
      expect(await videoRepository.count()).toBe(2);
    });

    it('should throw ChannelNotFoundException when the user has no channel', async () => {
      const user = await createUserWithoutChannel(dataSource);

      await expect(service.createDraft(user.id, dto())).rejects.toBeInstanceOf(
        ChannelNotFoundException,
      );
      expect(await videoRepository.count()).toBe(0);
    });
  });

  describe('signUploadParts', () => {
    it('should return presigned part URLs that accept a direct PUT to the storage', async () => {
      const created = await service.createDraft(owner.user.id, dto());

      const signed = await service.signUploadParts(
        owner.user.id,
        created.id,
        [1, 2],
      );

      expect(signed.expiresIn).toBe(3600);
      expect(signed.parts.map((part) => part.partNumber)).toEqual([1, 2]);
      const put = await fetch(signed.parts[0].url, {
        method: 'PUT',
        body: new Uint8Array(32),
      });
      expect(put.status).toBe(200);
      expect(put.headers.get('etag')).toBeTruthy();
    });

    it('should reject a video owned by another user', async () => {
      const created = await service.createDraft(owner.user.id, dto());
      const other = await createChannelOwner(dataSource);

      await expect(
        service.signUploadParts(other.user.id, created.id, [1]),
      ).rejects.toBeInstanceOf(VideoAccessDeniedException);
    });

    it('should reject an unknown video id', async () => {
      await expect(
        service.signUploadParts(owner.user.id, randomUUID(), [1]),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should reject a part number above the part count', async () => {
      const created = await service.createDraft(owner.user.id, dto());

      await expect(
        service.signUploadParts(owner.user.id, created.id, [4]),
      ).rejects.toBeInstanceOf(InvalidPartNumberException);
    });

    it('should reject a video that is no longer a draft', async () => {
      const created = await service.createDraft(owner.user.id, dto());
      await videoRepository.update(created.id, {
        status: VideoStatus.PROCESSING,
      });

      await expect(
        service.signUploadParts(owner.user.id, created.id, [1]),
      ).rejects.toBeInstanceOf(VideoUploadNotInProgressException);
    });
  });
});
