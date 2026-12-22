import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  createChannelOwner,
  createUserWithoutChannel,
  type ChannelOwner,
} from '../src/test/videos-test-fixtures';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';

const MIB = 1024 * 1024;
const TEN_GIB = 10 * 1024 * MIB;

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let jwtService: JwtService;
  let owner: ChannelOwner;
  let ownerToken: string;

  beforeAll(async () => {
    // Tests run inside the Compose network: sign URLs for the internal MinIO host.
    process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT;

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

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
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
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
      expect(response.body).toEqual({
        id: expect.any(String),
        slug: expect.stringMatching(/^[0-9A-Za-z]{11}$/),
        title: 'My trip',
        status: 'draft',
        upload: { partSize: 104857600, partCount: 3 },
      });
      const video = await videoRepository.findOneByOrFail({
        id: response.body.id,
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
      expect(response.body.error).toBe('VALIDATION_ERROR');
    });

    it('should reject a non-video content type with VALIDATION_ERROR', async () => {
      const response = await createDraft(ownerToken, {
        ...validBody,
        contentType: 'image/png',
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('VALIDATION_ERROR');
    });

    it('should reject unknown properties with VALIDATION_ERROR', async () => {
      const response = await createDraft(ownerToken, {
        ...validBody,
        status: 'ready',
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('VALIDATION_ERROR');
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
      expect(response.body.error).toBe('CHANNEL_NOT_FOUND');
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
      const draft = (await createDraft()).body;

      const response = await signParts(draft.id, { partNumbers: [1, 2] });

      expect(response.status).toBe(200);
      expect(response.body.expiresIn).toBe(3600);
      expect(response.body.parts).toEqual([
        { partNumber: 1, url: expect.any(String) },
        { partNumber: 2, url: expect.any(String) },
      ]);
      const put = await fetch(response.body.parts[0].url, {
        method: 'PUT',
        body: new Uint8Array(64),
      });
      expect(put.status).toBe(200);
      expect(put.headers.get('etag')).toBeTruthy();
    });

    it('should return 403 VIDEO_ACCESS_DENIED for another user', async () => {
      const draft = (await createDraft()).body;
      const other = await createChannelOwner(dataSource);

      const response = await signParts(
        draft.id,
        { partNumbers: [1] },
        tokenFor(other.user.id, other.user.email),
      );

      expect(response.status).toBe(403);
      expect(response.body.error).toBe('VIDEO_ACCESS_DENIED');
    });

    it('should return 400 INVALID_PART_NUMBER above the part count', async () => {
      const draft = (await createDraft()).body;

      const response = await signParts(draft.id, { partNumbers: [4] });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('INVALID_PART_NUMBER');
    });

    it('should return 404 VIDEO_NOT_FOUND for an unknown id', async () => {
      const response = await signParts(randomUUID(), { partNumbers: [1] });

      expect(response.status).toBe(404);
      expect(response.body.error).toBe('VIDEO_NOT_FOUND');
    });

    it('should return 400 VALIDATION_ERROR for an empty partNumbers list', async () => {
      const draft = (await createDraft()).body;

      const response = await signParts(draft.id, { partNumbers: [] });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('VALIDATION_ERROR');
    });

    it('should return 400 VALIDATION_ERROR for a non-UUID id', async () => {
      const response = await signParts('not-a-uuid', { partNumbers: [1] });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('VALIDATION_ERROR');
    });
  });
});
