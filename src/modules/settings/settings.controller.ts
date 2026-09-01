import { Body, Controller, Get, Param, ParseEnumPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ServiceDocumentType } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import { AdminGuard } from '../../common/auth/admin.guard';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { FEEDBACK_LIMIT, FEEDBACK_TTL_MS } from '../../common/throttling/throttle.config';
import { CreateFeedbackDto, PublishDocumentDto } from './dto/settings.dto';
import { FeedbackResponseDto, ServiceDocumentDto, SettingsResponseDto } from './dto/settings-response.dto';
import { SettingsService } from './settings.service';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';

// 실제 경로: /api/v1/settings ...
@ApiTags('settings')
@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @ApiOperation({ summary: '설정 화면 메뉴 + 문서 3종 현재 버전(비인증 — 약관/개인정보는 로그인 없이도 조회 가능)' })
  @ApiResponse({ status: 200, type: SettingsResponseDto })
  @Get()
  getSettings() {
    return this.settings.getSettings();
  }

  @ApiOperation({ summary: '문서 현재 활성 버전 단건 조회(비인증) — MP-BE-020' })
  @ApiResponse({ status: 200, type: ServiceDocumentDto })
  @ApiResponse({ status: 404, description: '해당 유형의 활성 버전이 아직 게시되지 않음', type: ErrorResponseDto })
  @ApiParam({ name: 'documentType', description: '문서 유형(terms, privacy 등) — 활성 버전 1건을 반환' })
  @Get('documents/:documentType')
  getDocument(@Param('documentType', new ParseEnumPipe(ServiceDocumentType)) documentType: ServiceDocumentType) {
    return this.settings.getActiveDocument(documentType);
  }

  @ApiOperation({ summary: '[운영자 전용] 문서 새 버전 게시(ADMIN_USER_IDS만 통과) — 이전 버전은 비활성화, 이력 보존' })
  @ApiResponse({ status: 201, type: ServiceDocumentDto })
  @ApiBearerAuth('access-token')
  @UseGuards(JwtAuthGuard, AdminGuard)
  @Post('documents')
  publishDocument(@Body() dto: PublishDocumentDto) {
    return this.settings.publishDocument(dto);
  }

  @ApiOperation({ summary: '피드백 등록(서비스의견·기능요청·오류제보·기타) — MP-BE-019' })
  @ApiResponse({ status: 201, type: FeedbackResponseDto })
  @ApiResponse({ status: 429, description: '분당 제출 한도 초과(RATE_LIMITED)', type: ErrorResponseDto })
  @ApiBearerAuth('access-token')
  @Throttle({ default: { limit: FEEDBACK_LIMIT, ttl: FEEDBACK_TTL_MS } })
  @UseGuards(JwtAuthGuard)
  @Post('feedback')
  createFeedback(@CurrentUser() u: AuthUser, @Body() dto: CreateFeedbackDto) {
    return this.settings.createFeedback(u.id, dto);
  }
}
