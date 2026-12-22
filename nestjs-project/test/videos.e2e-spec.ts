import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getQueueToken, getSharedConfigToken } from '@nestjs/bullmq';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { queueTestOptions } from '../src/test/queue-test-config';
import {
  createProcessingVideo,
  deleteStoredVideoObjects,
} from '../src/test/video-processing-fixtures';
import { StorageService } from '../src/storage/storage.service';
import {
  createChannelOwner,
  createUserWithoutChannel,
  type ChannelOwner,
} from '../src/test/videos-test-fixtures';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/video-processing.constants';

interface ErrorBody {
  error: string;
}

interface VideoBody {
  id: string;
  slug: string;
  title: string;
  status: string;
}

interface SignedPartsBody {
  parts: { partNumber: number; url: string }[];
  expiresIn: number;
}

/** supertest types `body` as `any`; narrow it once per assertion. */
function bodyOf<T>(response: request.Response): T {
  return response.body as T;
}

function locationOf(response: request.Response): string {
  return response.headers.location;
}

const MIB = 1024 * 1024;
const TEN_GIB = 10 * 1024 * MIB;

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let jwtService: JwtService;
  let owner: ChannelOwner;
  let ownerToken: string;
  let queue: Queue;
  let storage: StorageService;

  beforeAll(async () => {
    // Tests run inside the Compose network: sign URLs for the internal MinIO host.
    process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT;

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      // Keep test jobs away from the running video-worker (separate Redis key prefix).
      .overrideProvider(getSharedConfigToken())
      .useValue(queueTestOptions())
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    jwtService = moduleFixture.get(JwtService);
    queue = moduleFixture.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    storage = moduleFixture.get(StorageService);
  });

  afterAll(async () => {
    await deleteStoredVideoObjects(dataSource, storage);
    await app.close();
  });

  beforeEach(async () => {
    await deleteStoredVideoObjects(dataSource, storage);
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    owner = await createChannelOwner(dataSource);
    ownerToken = tokenFor(owner.user.id, owner.user.email);
  });

  function tokenFor(userId: string, email: string): string {
    return jwtService.sign({ sub: userId, email });
  }

  const validBody = {
    title: 'My trip',
    fileName: 'trip.mp4',
    fileSize: 250 * MIB,
    contentType: 'video/mp4',
  };

  async function createDraft(
    token = ownerToken,
    body: Record<string, unknown> = validBody,
  ): Promise<request.Response> {
    return request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  }

  describe('POST /videos', () => {
    it('should pre-register the video as draft and return the upload plan', async () => {
      const response = await createDraft();

      expect(response.status).toBe(201);
      const body = bodyOf<VideoBody & { upload: unknown }>(response);
      expect(Object.keys(body).sort()).toEqual(
        ['id', 'slug', 'status', 'title', 'upload'].sort(),
      );
      expect(body.slug).toMatch(/^[0-9A-Za-z]{11}$/);
      expect(body).toMatchObject({
        title: 'My trip',
        status: 'draft',
        upload: { partSize: 104857600, partCount: 3 },
      });
      const video = await videoRepository.findOneByOrFail({
        id: bodyOf<VideoBody>(response).id,
      });
      expect(video.status).toBe(VideoStatus.DRAFT);
      expect(video.channel_id).toBe(owner.channel.id);
      expect(video.upload_id).toEqual(expect.any(String));
    });

    it('should reject a file larger than 10 GiB with VALIDATION_ERROR', async () => {
      const response = await createDraft(ownerToken, {
        ...validBody,
        fileSize: TEN_GIB + 1,
      });

      expect(response.status).toBe(400);
      expect(bodyOf<ErrorBody>(response).error).toBe('VALIDATION_ERROR');
    });

    it('should reject a non-video content type with VALIDATION_ERROR', async () => {
      const response = await createDraft(ownerToken, {
        ...validBody,
        contentType: 'image/png',
      });

      expect(response.status).toBe(400);
      expect(bodyOf<ErrorBody>(response).error).toBe('VALIDATION_ERROR');
    });

    it('should reject unknown properties with VALIDATION_ERROR', async () => {
      const response = await createDraft(ownerToken, {
        ...validBody,
        status: 'ready',
      });

      expect(response.status).toBe(400);
      expect(bodyOf<ErrorBody>(response).error).toBe('VALIDATION_ERROR');
    });

    it('should return 401 without an access token', async () => {
      const response = await request(app.getHttpServer())
        .post('/videos')
        .send(validBody);

      expect(response.status).toBe(401);
    });

    it('should return 404 CHANNEL_NOT_FOUND when the user has no channel', async () => {
      const user = await createUserWithoutChannel(dataSource);

      const response = await createDraft(tokenFor(user.id, user.email));

      expect(response.status).toBe(404);
      expect(bodyOf<ErrorBody>(response).error).toBe('CHANNEL_NOT_FOUND');
    });
  });

  describe('POST /videos/:id/upload-parts', () => {
    async function signParts(
      videoId: string,
      body: Record<string, unknown>,
      token = ownerToken,
    ): Promise<request.Response> {
      return request(app.getHttpServer())
        .post(`/videos/${videoId}/upload-parts`)
        .set('Authorization', `Bearer ${token}`)
        .send(body);
    }

    it('should return presigned URLs that accept a direct PUT and return an ETag', async () => {
      const draft = bodyOf<VideoBody>(await createDraft());

      const response = await signParts(draft.id, { partNumbers: [1, 2] });

      expect(response.status).toBe(200);
      expect(bodyOf<SignedPartsBody>(response).expiresIn).toBe(3600);
      const { parts } = bodyOf<SignedPartsBody>(response);
      expect(parts.map((part) => part.partNumber)).toEqual([1, 2]);
      expect(parts.every((part) => part.url.startsWith('http'))).toBe(true);
      const put = await fetch(bodyOf<SignedPartsBody>(response).parts[0].url, {
        method: 'PUT',
        body: new Uint8Array(64),
      });
      expect(put.status).toBe(200);
      expect(put.headers.get('etag')).toBeTruthy();
    });

    it('should return 403 VIDEO_ACCESS_DENIED for another user', async () => {
      const draft = bodyOf<VideoBody>(await createDraft());
      const other = await createChannelOwner(dataSource);

      const response = await signParts(
        draft.id,
        { partNumbers: [1] },
        tokenFor(other.user.id, other.user.email),
      );

      expect(response.status).toBe(403);
      expect(bodyOf<ErrorBody>(response).error).toBe('VIDEO_ACCESS_DENIED');
    });

    it('should return 400 INVALID_PART_NUMBER above the part count', async () => {
      const draft = bodyOf<VideoBody>(await createDraft());

      const response = await signParts(draft.id, { partNumbers: [4] });

      expect(response.status).toBe(400);
      expect(bodyOf<ErrorBody>(response).error).toBe('INVALID_PART_NUMBER');
    });

    it('should return 404 VIDEO_NOT_FOUND for an unknown id', async () => {
      const response = await signParts(randomUUID(), { partNumbers: [1] });

      expect(response.status).toBe(404);
      expect(bodyOf<ErrorBody>(response).error).toBe('VIDEO_NOT_FOUND');
    });

    it('should return 400 VALIDATION_ERROR for an empty partNumbers list', async () => {
      const draft = bodyOf<VideoBody>(await createDraft());

      const response = await signParts(draft.id, { partNumbers: [] });

      expect(response.status).toBe(400);
      expect(bodyOf<ErrorBody>(response).error).toBe('VALIDATION_ERROR');
    });

    it('should return 400 VALIDATION_ERROR for a non-UUID id', async () => {
      const response = await signParts('not-a-uuid', { partNumbers: [1] });

      expect(response.status).toBe(400);
      expect(bodyOf<ErrorBody>(response).error).toBe('VALIDATION_ERROR');
    });
  });

  describe('POST /videos/:id/upload-completion', () => {
    const FILE_SIZE = 2048;

    async function uploadFile(
      bytes = FILE_SIZE,
      declared = FILE_SIZE,
    ): Promise<{ id: string; parts: { partNumber: number; etag: string }[] }> {
      const draft = bodyOf<VideoBody>(
        await createDraft(ownerToken, { ...validBody, fileSize: declared }),
      );
      const signed = await request(app.getHttpServer())
        .post(`/videos/${draft.id}/upload-parts`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ partNumbers: [1] });
      const put = await fetch(bodyOf<SignedPartsBody>(signed).parts[0].url, {
        method: 'PUT',
        body: new Uint8Array(bytes),
      });
      return {
        id: draft.id,
        parts: [{ partNumber: 1, etag: put.headers.get('etag') as string }],
      };
    }

    async function complete(
      videoId: string,
      body: Record<string, unknown>,
    ): Promise<request.Response> {
      return request(app.getHttpServer())
        .post(`/videos/${videoId}/upload-completion`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .send(body);
    }

    it('should complete the upload, set processing and enqueue process-video', async () => {
      const { id, parts } = await uploadFile();

      const response = await complete(id, { parts });

      expect(response.status).toBe(200);
      const body = bodyOf<VideoBody>(response);
      expect(body).toMatchObject({
        id,
        title: 'My trip',
        status: 'processing',
      });
      expect(body.slug).toMatch(/^[0-9A-Za-z]{11}$/);
      const video = await videoRepository.findOneByOrFail({ id });
      expect(video.status).toBe(VideoStatus.PROCESSING);
      const job = await queue.getJob(id);
      expect(job?.name).toBe('process-video');
      expect(job?.data).toEqual({ videoId: id });
    });

    it('should return 409 VIDEO_UPLOAD_NOT_IN_PROGRESS on a repeated completion', async () => {
      const { id, parts } = await uploadFile();
      await complete(id, { parts });

      const response = await complete(id, { parts });

      expect(response.status).toBe(409);
      expect(bodyOf<ErrorBody>(response).error).toBe(
        'VIDEO_UPLOAD_NOT_IN_PROGRESS',
      );
      expect(await queue.getJobCountByTypes('waiting', 'delayed')).toBe(1);
    });

    it('should return 400 UPLOAD_SIZE_MISMATCH and mark the video failed when sizes differ', async () => {
      const { id, parts } = await uploadFile(FILE_SIZE, FILE_SIZE * 2);

      const response = await complete(id, { parts });

      expect(response.status).toBe(400);
      expect(bodyOf<ErrorBody>(response).error).toBe('UPLOAD_SIZE_MISMATCH');
      const video = await videoRepository.findOneByOrFail({ id });
      expect(video.status).toBe(VideoStatus.FAILED);
      expect(video.failure_reason).toEqual(expect.any(String));
    });

    it('should return 400 UPLOAD_INCOMPLETE for an invalid ETag and keep the draft', async () => {
      const { id } = await uploadFile();

      const response = await complete(id, {
        parts: [{ partNumber: 1, etag: '"00000000000000000000000000000000"' }],
      });

      expect(response.status).toBe(400);
      expect(bodyOf<ErrorBody>(response).error).toBe('UPLOAD_INCOMPLETE');
      const video = await videoRepository.findOneByOrFail({ id });
      expect(video.status).toBe(VideoStatus.DRAFT);
    });

    it('should return 400 VALIDATION_ERROR for parts without etag', async () => {
      const { id } = await uploadFile();

      const response = await complete(id, { parts: [{ partNumber: 1 }] });

      expect(response.status).toBe(400);
      expect(bodyOf<ErrorBody>(response).error).toBe('VALIDATION_ERROR');
    });

    it('should return 403 VIDEO_ACCESS_DENIED for another user', async () => {
      const { id, parts } = await uploadFile();
      const other = await createChannelOwner(dataSource);

      const response = await request(app.getHttpServer())
        .post(`/videos/${id}/upload-completion`)
        .set(
          'Authorization',
          `Bearer ${tokenFor(other.user.id, other.user.email)}`,
        )
        .send({ parts });

      expect(response.status).toBe(403);
      expect(bodyOf<ErrorBody>(response).error).toBe('VIDEO_ACCESS_DENIED');
    });
  });

  describe('GET /videos/:slug/stream and /download', () => {
    async function videoWithStatus(status: VideoStatus): Promise<Video> {
      const video = await createProcessingVideo(dataSource, storage, owner);
      await videoRepository.update(video.id, { status });
      return video;
    }

    it('should redirect anonymously (302) to a URL that serves 206 Partial Content', async () => {
      const video = await videoWithStatus(VideoStatus.READY);

      const response = await request(app.getHttpServer()).get(
        `/videos/${video.slug}/stream`,
      );

      expect(response.status).toBe(302);
      expect(locationOf(response)).toContain(video.storage_key);
      const ranged = await fetch(locationOf(response), {
        headers: { Range: 'bytes=0-1023' },
      });
      expect(ranged.status).toBe(206);
      expect(ranged.headers.get('content-type')).toBe('video/mp4');
      expect((await ranged.arrayBuffer()).byteLength).toBe(1024);
    });

    it('should redirect the download to a URL answered as an attachment', async () => {
      const video = await videoWithStatus(VideoStatus.READY);

      const response = await request(app.getHttpServer()).get(
        `/videos/${video.slug}/download`,
      );

      expect(response.status).toBe(302);
      const file = await fetch(locationOf(response));
      expect(file.status).toBe(200);
      expect(file.headers.get('content-disposition')).toContain(
        'attachment; filename="sample.mp4"',
      );
      expect((await file.arrayBuffer()).byteLength).toBe(video.file_size_bytes);
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.FAILED])(
      'should return 404 VIDEO_NOT_FOUND for a %s video',
      async (status) => {
        const video = await videoWithStatus(status);

        const stream = await request(app.getHttpServer()).get(
          `/videos/${video.slug}/stream`,
        );
        const download = await request(app.getHttpServer()).get(
          `/videos/${video.slug}/download`,
        );

        expect(stream.status).toBe(404);
        expect(bodyOf<ErrorBody>(stream).error).toBe('VIDEO_NOT_FOUND');
        expect(download.status).toBe(404);
      },
    );

    it('should return 404 VIDEO_NOT_FOUND for an unknown slug', async () => {
      const response = await request(app.getHttpServer()).get(
        '/videos/XXXXXXXXXXX/stream',
      );

      expect(response.status).toBe(404);
      expect(bodyOf<ErrorBody>(response).error).toBe('VIDEO_NOT_FOUND');
    });
  });
});
