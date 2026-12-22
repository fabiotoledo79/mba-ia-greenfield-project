import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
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
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { VideoStatus } from './entities/video.entity';
import { VideosService } from './videos.service';
import type { CreatedVideo } from './videos.types';

const VIDEO_SUMMARY_PROPERTIES = {
  id: { type: 'string', format: 'uuid' },
  slug: { type: 'string', example: 'aZ3kP9qLm0X' },
  title: { type: 'string' },
  status: { type: 'string', enum: Object.values(VideoStatus) },
};

const ERROR_SCHEMA = { $ref: getSchemaPath(ApiErrorEnvelope) };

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
}
