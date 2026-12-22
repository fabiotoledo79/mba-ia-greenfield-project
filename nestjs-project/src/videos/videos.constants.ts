const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** Upload parameters fixed by phase-03-videos/TD-02. */
export const VIDEO_UPLOAD = {
  MAX_FILE_SIZE_BYTES: 10 * GIB,
  PART_SIZE_BYTES: 100 * MIB,
  MAX_PART_NUMBERS_PER_REQUEST: 100,
  MAX_PARTS: 10_000,
} as const;

export const VIDEO_STORAGE_KEYS = {
  original: (videoId: string): string => `videos/${videoId}/original`,
  thumbnail: (videoId: string): string => `videos/${videoId}/thumbnail.jpg`,
} as const;

export const VIDEO_CONTENT_TYPE_PATTERN = /^video\/[\w.+-]+$/;

export const MAX_SLUG_ATTEMPTS = 5;
