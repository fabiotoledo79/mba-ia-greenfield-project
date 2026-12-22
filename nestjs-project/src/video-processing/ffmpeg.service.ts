import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Injectable } from '@nestjs/common';
import type { VideoMetadata } from '../videos/entities/video.entity';
import { NotAVideoError } from './video-processing.errors';

const execFileAsync = promisify(execFile);

/** Thumbnail parameters from phase-03-videos/TD-05. */
const THUMBNAIL = {
  POSITION_RATIO: 0.1,
  MAX_WIDTH: 1280,
} as const;
const MAX_THUMBNAIL_BYTES = 20 * 1024 * 1024;
const INVALID_INPUT_PATTERN = /Invalid data found when processing input/i;

export interface ProbeResult extends VideoMetadata {
  durationSeconds: number | null;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    format_name?: string;
    bit_rate?: string;
    size?: string;
  };
}

function toNumber(value: string | number | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Runs the system `ffprobe` / `ffmpeg` binaries against a (presigned) storage
 * URL: they read only the header and one frame through HTTP range requests,
 * so the full file never has to be downloaded.
 */
@Injectable()
export class FfmpegService {
  async probe(url: string): Promise<ProbeResult> {
    let stdout: string;
    try {
      ({ stdout } = await execFileAsync('ffprobe', [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        url,
      ]));
    } catch (err) {
      const stderr = (err as { stderr?: string }).stderr ?? '';
      if (INVALID_INPUT_PATTERN.test(stderr)) {
        throw new NotAVideoError();
      }
      throw err;
    }

    const output = JSON.parse(stdout) as FfprobeOutput;
    const streams = output.streams ?? [];
    const video = streams.find((stream) => stream.codec_type === 'video');
    if (!video) {
      throw new NotAVideoError('The uploaded file has no video stream');
    }
    const audio = streams.find((stream) => stream.codec_type === 'audio');
    const format = output.format ?? {};

    return {
      durationSeconds: toNumber(format.duration),
      width: video.width ?? null,
      height: video.height ?? null,
      videoCodec: video.codec_name ?? null,
      audioCodec: audio?.codec_name ?? null,
      formatName: format.format_name ?? null,
      bitRate: toNumber(format.bit_rate),
      sizeBytes: toNumber(format.size),
    };
  }

  /** JPEG frame taken at 10% of the duration (0s when unknown), at most 1280px wide. */
  async extractThumbnail(
    url: string,
    durationSeconds: number | null,
  ): Promise<Buffer> {
    const position = durationSeconds
      ? durationSeconds * THUMBNAIL.POSITION_RATIO
      : 0;
    const { stdout } = await execFileAsync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        position.toFixed(3),
        '-i',
        url,
        '-frames:v',
        '1',
        '-vf',
        `scale='min(${THUMBNAIL.MAX_WIDTH},iw)':-2`,
        '-f',
        'image2pipe',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: MAX_THUMBNAIL_BYTES },
    );
    if (stdout.length === 0) {
      throw new Error('ffmpeg produced no thumbnail frame');
    }
    return stdout;
  }
}
