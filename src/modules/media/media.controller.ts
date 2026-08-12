import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { CreateUploadDto, SetMediaCropDto } from './dto/media.dto';
import { MediaService } from './media.service';

// 실제 경로: /api/v1/media ...  (모두 인증 필요)
@ApiTags('media')
@ApiBearerAuth('access-token')
@Controller('media')
@UseGuards(JwtAuthGuard)
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @ApiOperation({ summary: 'S3 presigned 업로드 URL 발급(직접 업로드용)' })
  @Post('upload-url')
  createUploadUrl(@CurrentUser() u: AuthUser, @Body() dto: CreateUploadDto) {
    return this.media.createUploadUrl(u.id, dto);
  }

  @ApiOperation({ summary: '업로드 완료 통보 — 인코딩/썸네일 파이프라인 트리거' })
  @Post(':id/complete')
  complete(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.media.complete(u.id, BigInt(id));
  }

  @ApiOperation({ summary: '미디어 상태/URL 조회(pending/encoding/ready/failed)' })
  @Get(':id')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.media.get(u.id, BigInt(id));
  }

  @ApiOperation({ summary: '미디어 crop 저장(원본과 분리 — 원본은 변경 안 됨, 재수정 가능) — MP-BE-009' })
  @Patch(':id/crop')
  setCrop(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: SetMediaCropDto) {
    return this.media.setCrop(u.id, BigInt(id), dto);
  }
}
