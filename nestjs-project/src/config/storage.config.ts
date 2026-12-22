import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  endpoint: process.env.S3_ENDPOINT ?? 'http://minio:9000',
  publicEndpoint: process.env.S3_PUBLIC_ENDPOINT ?? 'http://localhost:9000',
  region: process.env.S3_REGION ?? 'us-east-1',
  accessKeyId: process.env.S3_ACCESS_KEY ?? '',
  secretAccessKey: process.env.S3_SECRET_KEY ?? '',
  bucket: process.env.S3_BUCKET ?? 'streamtube-videos',
  uploadPartUrlExpirationSeconds: parseInt(
    process.env.UPLOAD_PART_URL_EXPIRATION_SECONDS ?? '3600',
    10,
  ),
  playbackUrlExpirationSeconds: parseInt(
    process.env.PLAYBACK_URL_EXPIRATION_SECONDS ?? '21600',
    10,
  ),
}));
