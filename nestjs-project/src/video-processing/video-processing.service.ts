import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { UnrecoverableError } from 'bullmq';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VIDEO_STORAGE_KEYS } from '../videos/videos.constants';
import { FfmpegService } from './ffmpeg.service';
import { NotAVideoError } from './video-processing.errors';

/** Lifetime of the internal URL ffprobe/ffmpeg read the original through. */
const SOURCE_URL_EXPIRATION_SECONDS = 3600;
const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

@Injectable()
export class VideoProcessingService {
  private readonly logger = new Logger(VideoProcessingService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly ffmpegService: FfmpegService,
  ) {}

  /**
   * Extracts metadata and the thumbnail and moves the video to `ready`.
   * On error the video becomes `failed` (with the reason) when no retry is
   * left or the file is not a video; otherwise it stays `processing` and the
   * error is rethrown so the queue retries the job.
   */
  async process(videoId: string, isFinalAttempt: boolean): Promise<void> {
    const video = await this.videoRepository.findOneBy({ id: videoId });
    if (!video || video.status !== VideoStatus.PROCESSING) {
      this.logger.warn(
        `Skipping video ${videoId}: ${video ? `status is ${video.status}` : 'not found'}`,
      );
      return;
    }

    try {
      await this.extractAndPersist(video);
    } catch (err) {
      const notAVideo = err instanceof NotAVideoError;
      if (notAVideo || isFinalAttempt) {
        await this.markFailed(video.id, (err as Error).message);
      }
      if (notAVideo) {
        throw new UnrecoverableError(err.message);
      }
      throw err;
    }
  }

  private async extractAndPersist(video: Video): Promise<void> {
    const sourceUrl = await this.storageService.presignGetObject(
      video.storage_key,
      { public: false, expiresIn: SOURCE_URL_EXPIRATION_SECONDS },
    );
    const { durationSeconds, ...metadata } =
      await this.ffmpegService.probe(sourceUrl);
    const thumbnail = await this.ffmpegService.extractThumbnail(
      sourceUrl,
      durationSeconds,
    );
    const thumbnailKey = VIDEO_STORAGE_KEYS.thumbnail(video.id);
    await this.storageService.putObject(
      thumbnailKey,
      thumbnail,
      THUMBNAIL_CONTENT_TYPE,
    );

    await this.videoRepository.update(
      { id: video.id, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        duration_seconds: durationSeconds,
        metadata,
        thumbnail_key: thumbnailKey,
        failure_reason: null,
      },
    );
  }

  private async markFailed(videoId: string, reason: string): Promise<void> {
    await this.videoRepository.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      { status: VideoStatus.FAILED, failure_reason: reason },
    );
  }
}
