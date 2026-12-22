import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Test, TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import { storageTestConfig } from '../test/storage-test-config';
import { FfmpegService } from './ffmpeg.service';
import { NotAVideoError } from './video-processing.errors';

const SAMPLE_VIDEO = join(__dirname, '../../test/fixtures/sample.mp4');

/** Width/height from the JPEG SOF0/SOF2 marker. */
function jpegSize(jpeg: Buffer): { width: number; height: number } {
  let offset = 2;
  while (offset < jpeg.length) {
    const marker = jpeg.readUInt16BE(offset);
    const length = jpeg.readUInt16BE(offset + 2);
    if (marker === 0xffc0 || marker === 0xffc2) {
      return {
        height: jpeg.readUInt16BE(offset + 5),
        width: jpeg.readUInt16BE(offset + 7),
      };
    }
    offset += 2 + length;
  }
  throw new Error('No SOF marker found');
}

describe('FfmpegService (integration, real ffprobe/ffmpeg over MinIO)', () => {
  let module: TestingModule;
  let ffmpeg: FfmpegService;
  let storage: StorageService;
  const keys: string[] = [];

  async function storedUrl(body: Buffer, contentType: string): Promise<string> {
    const key = `test/${randomUUID()}/original`;
    keys.push(key);
    await storage.putObject(key, body, contentType);
    return storage.presignGetObject(key, { public: false, expiresIn: 300 });
  }

  beforeAll(async () => {
    module = await Test.createTestingModule({
      providers: [
        FfmpegService,
        StorageService,
        { provide: storageConfig.KEY, useValue: storageTestConfig() },
      ],
    }).compile();
    await module.init();
    ffmpeg = module.get(FfmpegService);
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await Promise.all(keys.map((key) => storage.deleteObject(key)));
    await module.close();
  });

  it('should extract duration and stream metadata from the stored video', async () => {
    const url = await storedUrl(readFileSync(SAMPLE_VIDEO), 'video/mp4');

    const result = await ffmpeg.probe(url);

    expect(result.durationSeconds).toBeCloseTo(2, 1);
    expect(result).toMatchObject({
      width: 1920,
      height: 1080,
      videoCodec: 'h264',
      audioCodec: 'aac',
      sizeBytes: readFileSync(SAMPLE_VIDEO).length,
    });
    expect(result.formatName).toContain('mp4');
    expect(result.bitRate).toBeGreaterThan(0);
  });

  it('should extract a JPEG thumbnail scaled to at most 1280px wide', async () => {
    const url = await storedUrl(readFileSync(SAMPLE_VIDEO), 'video/mp4');

    const jpeg = await ffmpeg.extractThumbnail(url, 2);

    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(jpegSize(jpeg)).toEqual({ width: 1280, height: 720 });
  });

  it('should fall back to the first frame when the duration is unknown', async () => {
    const url = await storedUrl(readFileSync(SAMPLE_VIDEO), 'video/mp4');

    const jpeg = await ffmpeg.extractThumbnail(url, null);

    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it('should throw NotAVideoError for a file that is not a video', async () => {
    const url = await storedUrl(
      Buffer.from('definitely not a video file '.repeat(100)),
      'video/mp4',
    );

    await expect(ffmpeg.probe(url)).rejects.toBeInstanceOf(NotAVideoError);
  });
});
