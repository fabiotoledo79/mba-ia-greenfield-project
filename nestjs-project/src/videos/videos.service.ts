import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { isUniqueViolationOn } from '../common/database/pg-errors';
import { ChannelNotFoundException } from '../common/exceptions/domain.exception';
import { StorageService } from '../storage/storage.service';
import { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generateVideoSlug } from './slug.util';
import {
  MAX_SLUG_ATTEMPTS,
  VIDEO_STORAGE_KEYS,
  VIDEO_UPLOAD,
} from './videos.constants';
import type { CreatedVideo, VideoSummary } from './videos.types';

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly dataSource: DataSource,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
  ) {}

  /**
   * Pre-registers the video as `draft` and opens the multipart upload in the
   * object storage. The client then uploads the bytes straight to the storage.
   */
  async createDraft(userId: string, dto: CreateVideoDto): Promise<CreatedVideo> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new ChannelNotFoundException();
    }

    const id = randomUUID();
    const storageKey = VIDEO_STORAGE_KEYS.original(id);
    const uploadId = await this.storageService.createMultipartUpload(
      storageKey,
      dto.contentType,
    );

    let video: Video;
    try {
      video = await this.insertWithUniqueSlug({
        id,
        channel_id: channel.id,
        title: dto.title,
        status: VideoStatus.DRAFT,
        original_file_name: dto.fileName,
        content_type: dto.contentType,
        file_size_bytes: dto.fileSize,
        storage_key: storageKey,
        upload_id: uploadId,
      });
    } catch (err) {
      await this.storageService.abortMultipartUpload(storageKey, uploadId);
      throw err;
    }

    return {
      ...this.toSummary(video),
      upload: {
        partSize: VIDEO_UPLOAD.PART_SIZE_BYTES,
        partCount: this.partCount(video),
      },
    };
  }

  private partCount(video: Video): number {
    return Math.ceil(video.file_size_bytes / VIDEO_UPLOAD.PART_SIZE_BYTES);
  }

  private toSummary(video: Video): VideoSummary {
    return {
      id: video.id,
      slug: video.slug,
      title: video.title,
      status: video.status,
    };
  }

  /** Inserts the video, retrying with a new slug on a unique collision (SAVEPOINT per attempt). */
  private async insertWithUniqueSlug(
    data: Omit<Partial<Video>, 'slug'>,
  ): Promise<Video> {
    return this.dataSource.transaction(async (manager) => {
      for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
        const savepoint = `video_slug_attempt_${attempt}`;
        await manager.query(`SAVEPOINT ${savepoint}`);
        try {
          const video = await manager.save(
            manager.create(Video, { ...data, slug: generateVideoSlug() }),
          );
          await manager.query(`RELEASE SAVEPOINT ${savepoint}`);
          return video;
        } catch (err) {
          await manager.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          if (!isUniqueViolationOn(err, 'slug')) throw err;
        }
      }
      throw new Error(
        `Video slug collision could not be resolved after ${MAX_SLUG_ATTEMPTS} attempts`,
      );
    });
  }
}
