import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { isUniqueViolationOn } from '../common/database/pg-errors';
import {
  ChannelNotFoundException,
  InvalidPartNumberException,
  UploadIncompleteException,
  UploadSizeMismatchException,
  VideoAccessDeniedException,
  VideoNotFoundException,
  VideoUploadNotInProgressException,
} from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import { MultipartUploadRejectedError } from '../storage/storage.errors';
import {
  NO_SUCH_UPLOAD,
  StorageService,
  type CompletedPart,
} from '../storage/storage.service';
import { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generateVideoSlug } from './slug.util';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from './video-processing.constants';
import {
  MAX_SLUG_ATTEMPTS,
  VIDEO_STORAGE_KEYS,
  VIDEO_UPLOAD,
} from './videos.constants';
import type {
  CreatedVideo,
  SignedUploadParts,
  VideoSummary,
} from './videos.types';

export type PlaybackDisposition = 'inline' | 'attachment';

/** `Content-Disposition` with an ASCII fallback name plus the RFC 5987 UTF-8 name. */
function attachmentDisposition(fileName: string): string {
  const asciiName = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly dataSource: DataSource,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    @Inject(storageConfig.KEY)
    private readonly storage: ConfigType<typeof storageConfig>,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue<ProcessVideoJobData>,
  ) {}

  /**
   * Pre-registers the video as `draft` and opens the multipart upload in the
   * object storage. The client then uploads the bytes straight to the storage.
   */
  async createDraft(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<CreatedVideo> {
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

  /** Signs `UploadPart` URLs on demand, so a resumed upload can ask for fresh ones. */
  async signUploadParts(
    userId: string,
    videoId: string,
    partNumbers: number[],
  ): Promise<SignedUploadParts> {
    const video = await this.findOwnedDraft(userId, videoId);
    const partCount = this.partCount(video);
    if (partNumbers.some((partNumber) => partNumber > partCount)) {
      throw new InvalidPartNumberException(partCount);
    }

    const parts = await Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await this.storageService.presignUploadPart(
          video.storage_key,
          video.upload_id as string,
          partNumber,
        ),
      })),
    );
    return { parts, expiresIn: this.storage.uploadPartUrlExpirationSeconds };
  }

  /**
   * Presigned URL for playback (`inline`) or download (`attachment`) of a
   * `ready` video. The storage serves the bytes, including range requests (206).
   */
  async getPlaybackUrl(
    slug: string,
    disposition: PlaybackDisposition,
  ): Promise<string> {
    const video = await this.videoRepository.findOneBy({
      slug,
      status: VideoStatus.READY,
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    return this.storageService.presignGetObject(video.storage_key, {
      public: true,
      expiresIn: this.storage.playbackUrlExpirationSeconds,
      contentType: video.content_type,
      contentDisposition:
        disposition === 'attachment'
          ? attachmentDisposition(video.original_file_name)
          : undefined,
    });
  }

  /**
   * Completes the multipart upload, checks the stored size, moves the video to
   * `processing` and enqueues `process-video`. The job is only published after
   * the status change is committed; if publishing fails the video goes back to
   * `draft` so the client can retry the completion.
   */
  async completeUpload(
    userId: string,
    videoId: string,
    parts: CompletedPart[],
  ): Promise<VideoSummary> {
    const video = await this.findOwnedDraft(userId, videoId);
    const uploadId = video.upload_id as string;

    await this.completeStoredUpload(video, uploadId, parts);
    await this.assertStoredSize(video);

    const moved = await this.videoRepository.update(
      { id: video.id, status: VideoStatus.DRAFT },
      { status: VideoStatus.PROCESSING, upload_id: null },
    );
    if (!moved.affected) {
      throw new VideoUploadNotInProgressException();
    }

    try {
      await this.processingQueue.add(
        PROCESS_VIDEO_JOB,
        { videoId: video.id },
        { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: video.id },
      );
    } catch (err) {
      await this.videoRepository.update(video.id, {
        status: VideoStatus.DRAFT,
        upload_id: uploadId,
      });
      throw err;
    }

    return this.toSummary({ ...video, status: VideoStatus.PROCESSING });
  }

  private async completeStoredUpload(
    video: Video,
    uploadId: string,
    parts: CompletedPart[],
  ): Promise<void> {
    try {
      await this.storageService.completeMultipartUpload(
        video.storage_key,
        uploadId,
        parts,
      );
    } catch (err) {
      if (!(err instanceof MultipartUploadRejectedError)) throw err;
      // A retry after a failed enqueue: the upload was already assembled.
      const alreadyAssembled =
        err.code === NO_SUCH_UPLOAD &&
        (await this.storageService.findObjectSize(video.storage_key)) !== null;
      if (!alreadyAssembled) {
        throw new UploadIncompleteException();
      }
    }
  }

  private async assertStoredSize(video: Video): Promise<void> {
    const size = await this.storageService.findObjectSize(video.storage_key);
    if (size === null) {
      throw new UploadIncompleteException();
    }
    if (
      size === video.file_size_bytes &&
      size <= VIDEO_UPLOAD.MAX_FILE_SIZE_BYTES
    ) {
      return;
    }

    await this.storageService.deleteObject(video.storage_key);
    await this.videoRepository.update(video.id, {
      status: VideoStatus.FAILED,
      upload_id: null,
      failure_reason: `Uploaded file has ${size} bytes but ${video.file_size_bytes} bytes were declared`,
    });
    throw new UploadSizeMismatchException();
  }

  private async findOwnedDraft(
    userId: string,
    videoId: string,
  ): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
      relations: { channel: true },
    });
    if (!video) {
      throw new VideoNotFoundException();
    }
    if (video.channel.user_id !== userId) {
      throw new VideoAccessDeniedException();
    }
    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new VideoUploadNotInProgressException();
    }
    return video;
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
