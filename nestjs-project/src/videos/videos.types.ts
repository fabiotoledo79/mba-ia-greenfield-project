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

export interface SignedUploadPart {
  partNumber: number;
  url: string;
}

export interface SignedUploadParts {
  parts: SignedUploadPart[];
  expiresIn: number;
}
