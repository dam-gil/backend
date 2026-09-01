import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { CreateUploadDto, SetMediaCropDto } from './dto/media.dto';
import {
  MediaCompleteResponseDto,
  MediaCropResponseDto,
  MediaDetailResponseDto,
  MediaUploadUrlResponseDto,
} from './dto/media-response.dto';
import { MediaService } from './media.service';

// 실제 경로: /api/v1/media ...  (모두 인증 필요)
@ApiTags('media')
@ApiBearerAuth('access-token')
@Controller('media')
@UseGuards(JwtAuthGuard)
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @ApiOperation({ summary: 'S3 presigned 업로드 URL 발급(직접 업로드용)' })
  @ApiResponse({ status: 201, type: MediaUploadUrlResponseDto })
  @Post('upload-url')
  createUploadUrl(@CurrentUser() u: AuthUser, @Body() dto: CreateUploadDto) {
    return this.media.createUploadUrl(u.id, dto);
  }

  @ApiOperation({ summary: '업로드 완료 통보 — 인코딩/썸네일 파이프라인 트리거' })
  @ApiParam({ name: 'id', description: 'Media id(POST /media/upload-url 이 돌려준 mediaId)' })
  @ApiResponse({ status: 201, type: MediaCompleteResponseDto })
  @ApiResponse({
    status: 400,
    description:
      'UPLOAD_NOT_FOUND(presigned URL 로 먼저 올리지 않음) | FILE_TOO_LARGE | MIME_MISMATCH | FORMAT_MISMATCH — ' +
      '실제 업로드된 바이트를 HEAD+매직넘버로 사후검증해 위반 시 객체를 삭제하고 거부한다',
    type: ErrorResponseDto,
  })
  @Post(':id/complete')
  complete(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.media.complete(u.id, BigInt(id));
  }

  @ApiOperation({ summary: '미디어 상태/URL 조회(pending/encoding/ready/failed)' })
  @ApiParam({ name: 'id', description: 'Media id(POST /media/upload-url 이 돌려준 mediaId)' })
  @ApiResponse({ status: 200, type: MediaDetailResponseDto })
  @ApiResponse({ status: 403, description: 'FORBIDDEN — 소유자가 아니고, 이 미디어가 속한 여행이 공개(public)도 아님', type: ErrorResponseDto })
  @ApiResponse({ status: 404, description: 'NOT_FOUND — 없는 미디어', type: ErrorResponseDto })
  @Get(':id')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.media.get(u.id, BigInt(id));
  }

  @ApiOperation({ summary: '미디어 crop 저장(원본과 분리 — 원본은 변경 안 됨, 재수정 가능) — MP-BE-009' })
  @ApiParam({ name: 'id', description: 'Media id(POST /media/upload-url 이 돌려준 mediaId)' })
  @ApiResponse({ status: 200, type: MediaCropResponseDto })
  @Patch(':id/crop')
  setCrop(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: SetMediaCropDto) {
    return this.media.setCrop(u.id, BigInt(id), dto);
  }
}
