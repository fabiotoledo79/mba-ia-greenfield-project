import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Redirect,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { SignUploadPartsDto } from './dto/sign-upload-parts.dto';
import { VideoStatus } from './entities/video.entity';
import { VideosService } from './videos.service';
import type {
  CreatedVideo,
  SignedUploadParts,
  VideoSummary,
} from './videos.types';

const VIDEO_SUMMARY_PROPERTIES = {
  id: { type: 'string', format: 'uuid' },
  slug: { type: 'string', example: 'aZ3kP9qLm0X' },
  title: { type: 'string' },
  status: { type: 'string', enum: Object.values(VideoStatus) },
};

const ERROR_SCHEMA = { $ref: getSchemaPath(ApiErrorEnvelope) };

interface PlaybackRedirect {
  url: string;
  statusCode: HttpStatus.FOUND;
}

@ApiTags('videos')
@SkipThrottle()
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Pre-register a video and start its upload',
    description:
      'Creates the video as `draft` in the caller channel and opens a multipart upload in the object storage. ' +
      'The file bytes never pass through the API: the client asks for presigned part URLs and uploads directly to the storage.',
  })
  @ApiResponse({
    status: 201,
    description: 'Video pre-registered as draft',
    schema: {
      properties: {
        ...VIDEO_SUMMARY_PROPERTIES,
        upload: {
          type: 'object',
          properties: {
            partSize: { type: 'integer', example: 104857600 },
            partCount: { type: 'integer', example: 3 },
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'The authenticated user has no channel (CHANNEL_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreatedVideo> {
    return this.videosService.createDraft(user.sub, dto);
  }

  @Post(':id/upload-parts')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Sign upload URLs for file parts',
    description:
      'Returns presigned `PUT` URLs (valid for 1 hour by default) for the requested parts of a draft video. ' +
      'The client uploads each part directly to the object storage and keeps the returned `ETag` for the completion call.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned part URLs',
    schema: {
      properties: {
        parts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              partNumber: { type: 'integer', example: 1 },
              url: { type: 'string', format: 'uri' },
            },
          },
        },
        expiresIn: { type: 'integer', example: 3600 },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed, or a part number exceeds the part count (INVALID_PART_NUMBER)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 403,
    description: 'The video belongs to another channel (VIDEO_ACCESS_DENIED)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found (VIDEO_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description:
      'The video is not in draft / upload in progress (VIDEO_UPLOAD_NOT_IN_PROGRESS)',
    schema: ERROR_SCHEMA,
  })
  async signUploadParts(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SignUploadPartsDto,
  ): Promise<SignedUploadParts> {
    return this.videosService.signUploadParts(user.sub, id, dto.partNumbers);
  }

  @Post(':id/upload-completion')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete the upload and start processing',
    description:
      'Completes the multipart upload in the object storage, checks the stored size against the declared one, ' +
      'moves the video to `processing` and enqueues the background processing job (metadata + thumbnail).',
  })
  @ApiResponse({
    status: 200,
    description: 'Upload completed; video is processing',
    schema: { properties: VIDEO_SUMMARY_PROPERTIES },
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed, the storage rejected the parts (UPLOAD_INCOMPLETE) or the stored size differs from the declared one (UPLOAD_SIZE_MISMATCH)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 403,
    description: 'The video belongs to another channel (VIDEO_ACCESS_DENIED)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found (VIDEO_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  @ApiResponse({
    status: 409,
    description:
      'The video is not in draft / upload in progress (VIDEO_UPLOAD_NOT_IN_PROGRESS)',
    schema: ERROR_SCHEMA,
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<VideoSummary> {
    return this.videosService.completeUpload(user.sub, id, dto.parts);
  }

  @Public()
  @Get(':slug/stream')
  @Redirect()
  @ApiOperation({
    summary: 'Stream a video',
    description:
      'Redirects (302) to a short-lived presigned URL of the video file in the object storage, which serves HTTP range requests (206 Partial Content) for progressive playback. ' +
      'Only `ready` videos resolve. A BFF must call it with `redirect: "manual"` and relay the `Location` header.',
  })
  @ApiResponse({
    status: 302,
    description: 'Redirect to the presigned playback URL (Location header)',
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown slug or video not ready (VIDEO_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  async stream(@Param('slug') slug: string): Promise<PlaybackRedirect> {
    return {
      url: await this.videosService.getPlaybackUrl(slug, 'inline'),
      statusCode: HttpStatus.FOUND,
    };
  }

  @Public()
  @Get(':slug/download')
  @Redirect()
  @ApiOperation({
    summary: 'Download a video',
    description:
      'Redirects (302) to a short-lived presigned URL that downloads the original file as an attachment. Only `ready` videos resolve.',
  })
  @ApiResponse({
    status: 302,
    description: 'Redirect to the presigned download URL (Location header)',
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown slug or video not ready (VIDEO_NOT_FOUND)',
    schema: ERROR_SCHEMA,
  })
  async download(@Param('slug') slug: string): Promise<PlaybackRedirect> {
    return {
      url: await this.videosService.getPlaybackUrl(slug, 'attachment'),
      statusCode: HttpStatus.FOUND,
    };
  }
}
