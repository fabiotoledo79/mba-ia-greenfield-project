import { randomUUID } from 'node:crypto';
import { Test, TestingModule } from '@nestjs/testing';
import {
  DeleteBucketCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import storageConfig from '../config/storage.config';
import { storageTestConfig } from '../test/storage-test-config';
import { StorageService } from './storage.service';

const MIB = 1024 * 1024;

async function createService(
  overrides: Parameters<typeof storageTestConfig>[0] = {},
): Promise<{ module: TestingModule; service: StorageService }> {
  const module = await Test.createTestingModule({
    providers: [
      StorageService,
      { provide: storageConfig.KEY, useValue: storageTestConfig(overrides) },
    ],
  }).compile();
  await module.init();
  return { module, service: module.get(StorageService) };
}

function rawClient(): S3Client {
  const cfg = storageTestConfig();
  return new S3Client({
    endpoint: cfg.endpoint,
    region: cfg.region,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
    forcePathStyle: true,
  });
}

async function putPart(url: string, body: Buffer): Promise<string> {
  const response = await fetch(url, {
    method: 'PUT',
    body: new Uint8Array(body),
  });
  expect(response.status).toBe(200);
  const etag = response.headers.get('etag');
  expect(etag).toBeTruthy();
  return etag as string;
}

describe('StorageService (integration, MinIO)', () => {
  let module: TestingModule;
  let service: StorageService;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    ({ module, service } = await createService());
  });

  afterAll(async () => {
    await Promise.all(createdKeys.map((key) => service.deleteObject(key)));
    await module.close();
  });

  const newKey = (): string => {
    const key = `test/${randomUUID()}/original`;
    createdKeys.push(key);
    return key;
  };

  describe('ensureBucket', () => {
    it('should create a missing bucket on init and keep an existing one without error', async () => {
      const bucket = `test-${randomUUID()}`;
      const client = rawClient();

      const first = await createService({ bucket });
      await expect(
        client.send(new HeadBucketCommand({ Bucket: bucket })),
      ).resolves.toBeDefined();

      await expect(first.service.ensureBucket()).resolves.toBeUndefined();

      await first.module.close();
      await client.send(new DeleteBucketCommand({ Bucket: bucket }));
    });
  });

  describe('multipart upload through presigned part URLs', () => {
    it('should accept direct PUTs on presigned part URLs and assemble the object', async () => {
      const key = newKey();
      const part1 = Buffer.alloc(5 * MIB, 1);
      const part2 = Buffer.alloc(1024, 2);

      const uploadId = await service.createMultipartUpload(key, 'video/mp4');
      const etag1 = await putPart(
        await service.presignUploadPart(key, uploadId, 1),
        part1,
      );
      const etag2 = await putPart(
        await service.presignUploadPart(key, uploadId, 2),
        part2,
      );
      await service.completeMultipartUpload(key, uploadId, [
        { partNumber: 2, etag: etag2 },
        { partNumber: 1, etag: etag1 },
      ]);

      expect(await service.getObjectSize(key)).toBe(
        part1.length + part2.length,
      );
    });

    it('should reject completion with an unknown ETag', async () => {
      const key = newKey();
      const uploadId = await service.createMultipartUpload(key, 'video/mp4');
      await putPart(
        await service.presignUploadPart(key, uploadId, 1),
        Buffer.alloc(10, 1),
      );

      await expect(
        service.completeMultipartUpload(key, uploadId, [
          { partNumber: 1, etag: '"00000000000000000000000000000000"' },
        ]),
      ).rejects.toThrow();

      await service.abortMultipartUpload(key, uploadId);
    });
  });

  describe('objects and presigned GET URLs', () => {
    const content = Buffer.from('0123456789'.repeat(20));
    let key: string;

    beforeAll(async () => {
      key = newKey();
      await service.putObject(key, content, 'video/mp4');
    });

    it('should serve a byte range with 206 Partial Content', async () => {
      const url = await service.presignGetObject(key, {
        public: true,
        expiresIn: 60,
        contentType: 'video/mp4',
      });

      const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });

      expect(response.status).toBe(206);
      expect(response.headers.get('content-type')).toBe('video/mp4');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        content.subarray(0, 100),
      );
    });

    it('should answer with Content-Disposition attachment when requested', async () => {
      const url = await service.presignGetObject(key, {
        public: true,
        expiresIn: 60,
        contentDisposition: 'attachment; filename="clip.mp4"',
      });

      const response = await fetch(url);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toBe(
        'attachment; filename="clip.mp4"',
      );
    });

    it('should delete an object', async () => {
      const toDelete = newKey();
      await service.putObject(toDelete, Buffer.from('x'), 'text/plain');

      await service.deleteObject(toDelete);

      await expect(service.getObjectSize(toDelete)).rejects.toThrow();
    });
  });
});
