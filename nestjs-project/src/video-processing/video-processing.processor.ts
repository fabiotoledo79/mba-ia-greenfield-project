import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from '../videos/video-processing.constants';
import { VideoProcessingService } from './video-processing.service';

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(private readonly videoProcessingService: VideoProcessingService) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    // `attemptsMade` only counts finished attempts, so the current one is +1.
    const isFinalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    try {
      await this.videoProcessingService.process(
        job.data.videoId,
        isFinalAttempt,
      );
    } catch (err) {
      this.logger.warn(
        `Job ${job.id} (video ${job.data.videoId}) failed on attempt ${job.attemptsMade + 1}: ${(err as Error).message}`,
      );
      throw err;
    }
  }
}
