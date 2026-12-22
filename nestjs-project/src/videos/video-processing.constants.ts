import type { JobsOptions } from 'bullmq';

export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

/** Retry policy from phase-03-videos/TD-08: 3 attempts, exponential backoff. */
export const PROCESS_VIDEO_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1000 },
} as const satisfies JobsOptions;

export interface ProcessVideoJobData {
  videoId: string;
}
