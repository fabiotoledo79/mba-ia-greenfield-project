import { randomUUID } from 'node:crypto';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const TEN_GIB = 10 * 1024 * 1024 * 1024;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `video_owner_${randomUUID()}@example.com`,
      password: 'hashed',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'owner',
      nickname: `owner${Date.now()}`,
      user_id: user.id,
    });
  });

  function buildVideo(overrides: Partial<Video> = {}): Partial<Video> {
    const id = randomUUID();
    return {
      id,
      channel_id: channel.id,
      slug: randomUUID().replace(/-/g, '').slice(0, 11),
      title: 'My first video',
      original_file_name: 'clip.mp4',
      content_type: 'video/mp4',
      file_size_bytes: 1024,
      storage_key: `videos/${id}/original`,
      ...overrides,
    };
  }

  it('should persist status draft by default', async () => {
    const saved = await videoRepository.save(buildVideo());

    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.status).toBe(VideoStatus.DRAFT);
  });

  it('should reject two videos with the same slug (23505)', async () => {
    await videoRepository.save(buildVideo({ slug: 'AbCdEfGhIjK' }));

    const error = await videoRepository
      .save(buildVideo({ slug: 'AbCdEfGhIjK' }))
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(QueryFailedError);
    expect((error as QueryFailedError & { code: string }).code).toBe('23505');
  });

  it('should reject a video whose channel does not exist (FK)', async () => {
    const error = await videoRepository
      .save(buildVideo({ channel_id: randomUUID() }))
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(QueryFailedError);
    expect((error as QueryFailedError & { code: string }).code).toBe('23503');
  });

  it('should remove the channel videos when the channel is deleted', async () => {
    const saved = await videoRepository.save(buildVideo());

    await dataSource.getRepository(Channel).delete({ id: channel.id });

    expect(await videoRepository.findOneBy({ id: saved.id })).toBeNull();
  });

  it('should read file_size_bytes above 2^31 back as a number', async () => {
    const saved = await videoRepository.save(
      buildVideo({ file_size_bytes: TEN_GIB }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.file_size_bytes).toBe(TEN_GIB);
  });

  it('should read duration_seconds and metadata back with their types', async () => {
    const metadata = {
      width: 1920,
      height: 1080,
      videoCodec: 'h264',
      audioCodec: 'aac',
      formatName: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitRate: 5_000_000,
      sizeBytes: 1024,
    };
    const saved = await videoRepository.save(
      buildVideo({ duration_seconds: 12.345, metadata }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.duration_seconds).toBe(12.345);
    expect(found.metadata).toEqual(metadata);
  });
});
