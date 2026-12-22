import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { VIDEO_UPLOAD } from '../videos.constants';

export class UploadedPartDto {
  /** Part number (1-based) as signed by `upload-parts`. */
  @IsInt()
  @Min(1)
  partNumber: number;

  /** `ETag` header returned by the storage for this part's `PUT`. */
  @IsString()
  @IsNotEmpty()
  etag: string;
}

export class CompleteUploadDto {
  /** Every uploaded part with its `ETag`. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(VIDEO_UPLOAD.MAX_PARTS)
  @ValidateNested({ each: true })
  @Type(() => UploadedPartDto)
  parts: UploadedPartDto[];
}
