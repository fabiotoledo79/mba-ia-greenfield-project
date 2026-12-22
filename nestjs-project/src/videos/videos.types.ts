import type { VideoStatus } from './entities/video.entity';

export interface VideoSummary {
  id: string;
  slug: string;
  title: string;
  status: VideoStatus;
}

export interface UploadPlan {
  partSize: number;
  partCount: number;
}

export interface CreatedVideo extends VideoSummary {
  upload: UploadPlan;
}
