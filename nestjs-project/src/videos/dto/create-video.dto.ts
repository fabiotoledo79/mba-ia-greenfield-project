import { Transform } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  VIDEO_CONTENT_TYPE_PATTERN,
  VIDEO_UPLOAD,
} from '../videos.constants';

export class CreateVideoDto {
  /** Video title shown to viewers. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title: string;

  /** Original file name, used as the download file name. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName: string;

  /** File size in bytes (max 10 GiB = 10737418240). */
  @IsInt()
  @Min(1)
  @Max(VIDEO_UPLOAD.MAX_FILE_SIZE_BYTES)
  fileSize: number;

  /** MIME type of the file; must be a video type (e.g. `video/mp4`). */
  @IsString()
  @MaxLength(100)
  @Matches(VIDEO_CONTENT_TYPE_PATTERN, {
    message: 'contentType must be a video MIME type (video/*)',
  })
  contentType: string;
}
