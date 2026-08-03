import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '../../common/auth/admin.guard';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import {
  CreateBlockDto,
  CreateInquiryDto,
  CreateReportDto,
  UpdateReportStatusDto,
} from './dto/moderation.dto';
import { ModerationService } from './moderation.service';

// 신고·차단·문의 — 각 리소스 경로가 달라 클래스 프리픽스 없이 메서드별 전체 경로.
@ApiTags('moderation')
@ApiBearerAuth('access-token')
@Controller()
@UseGuards(JwtAuthGuard)
export class ModerationController {
  constructor(private readonly moderation: ModerationService) {}

  // ── 차단 ──
  @ApiOperation({ summary: '사용자 차단(양방향 — 서로의 콘텐츠가 안 보임)' })
  @Post('blocks')
  block(@CurrentUser() u: AuthUser, @Body() dto: CreateBlockDto) {
    return this.moderation.block(u.id, BigInt(dto.userId));
  }

  @ApiOperation({ summary: '차단 해제' })
  @Delete('blocks/:userId')
  unblock(@CurrentUser() u: AuthUser, @Param('userId', ParseIntPipe) userId: number) {
    return this.moderation.unblock(u.id, BigInt(userId));
  }

  @ApiOperation({ summary: '내가 차단한 사용자 목록' })
  @Get('blocks')
  listBlocks(@CurrentUser() u: AuthUser) {
    return this.moderation.listBlocks(u.id);
  }

  // ── 신고 ──
  @ApiOperation({ summary: '신고 접수(여행/댓글/사용자 등)' })
  @Post('reports')
  report(@CurrentUser() u: AuthUser, @Body() dto: CreateReportDto) {
    return this.moderation.createReport(u.id, dto);
  }

  @ApiOperation({ summary: '내가 접수한 신고 목록' })
  @Get('reports/me')
  myReports(@CurrentUser() u: AuthUser) {
    return this.moderation.listMyReports(u.id);
  }

  @ApiOperation({ summary: '[운영자 전용] 신고 상태 변경(ADMIN_USER_IDS 만 통과)' })
  // 운영자 신고 처리 (상태머신) — ADMIN_USER_IDS 만 통과
  @Patch('reports/:id/status')
  @UseGuards(AdminGuard)
  updateStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateReportStatusDto) {
    return this.moderation.updateReportStatus(BigInt(id), dto.status);
  }

  // ── 문의 ──
  @ApiOperation({ summary: '1:1 문의 접수' })
  @Post('inquiries')
  inquiry(@CurrentUser() u: AuthUser, @Body() dto: CreateInquiryDto) {
    return this.moderation.createInquiry(u.id, dto);
  }

  @ApiOperation({ summary: '내 문의 목록' })
  @Get('inquiries/me')
  myInquiries(@CurrentUser() u: AuthUser) {
    return this.moderation.listMyInquiries(u.id);
  }
}
