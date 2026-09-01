import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '../../common/auth/admin.guard';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import {
  CreateBlockDto,
  CreateInquiryDto,
  CreateReportDto,
  UpdateReportStatusDto,
} from './dto/moderation.dto';
import {
  BlockCreatedResponseDto,
  BlockItemDto,
  InquiryResponseDto,
  ReportCreatedResponseDto,
  ReportResponseDto,
} from './dto/moderation-response.dto';
import { DeletedResponseDto } from '../../common/dto/deleted-response.dto';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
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
  @ApiResponse({ status: 201, type: BlockCreatedResponseDto })
  @Post('blocks')
  block(@CurrentUser() u: AuthUser, @Body() dto: CreateBlockDto) {
    return this.moderation.block(u.id, BigInt(dto.userId));
  }

  @ApiOperation({ summary: '차단 해제' })
  @ApiParam({ name: 'userId', description: '차단 해제할 상대 사용자 id' })
  @ApiResponse({ status: 200, type: DeletedResponseDto })
  @Delete('blocks/:userId')
  unblock(@CurrentUser() u: AuthUser, @Param('userId', ParseIntPipe) userId: number) {
    return this.moderation.unblock(u.id, BigInt(userId));
  }

  @ApiOperation({ summary: '내가 차단한 사용자 목록' })
  @ApiResponse({ status: 200, type: [BlockItemDto], description: '차단이 없으면 빈 배열' })
  @Get('blocks')
  listBlocks(@CurrentUser() u: AuthUser) {
    return this.moderation.listBlocks(u.id);
  }

  // ── 신고 ──
  @ApiOperation({ summary: '신고 접수(여행/댓글/사용자 등)' })
  @ApiResponse({ status: 201, type: ReportCreatedResponseDto })
  @ApiResponse({ status: 404, description: 'NOT_FOUND — 신고 대상이 존재하지 않음(허수 신고 방지)', type: ErrorResponseDto })
  @Post('reports')
  report(@CurrentUser() u: AuthUser, @Body() dto: CreateReportDto) {
    return this.moderation.createReport(u.id, dto);
  }

  @ApiOperation({ summary: '내가 접수한 신고 목록' })
  @ApiResponse({ status: 200, type: [ReportResponseDto], description: '최신순. 없으면 빈 배열' })
  @Get('reports/me')
  myReports(@CurrentUser() u: AuthUser) {
    return this.moderation.listMyReports(u.id);
  }

  @ApiOperation({ summary: '[운영자 전용] 신고 상태 변경(ADMIN_USER_IDS 만 통과)' })
  // 운영자 신고 처리 (상태머신) — ADMIN_USER_IDS 만 통과
  @ApiParam({ name: 'id', description: '상태를 바꿀 신고 id' })
  @ApiResponse({ status: 200, type: ReportResponseDto, description: '같은 상태로의 전이는 현재 신고를 그대로 반환(멱등)' })
  @ApiResponse({ status: 409, description: '허용되지 않는 상태 전이', type: ErrorResponseDto })
  @Patch('reports/:id/status')
  @UseGuards(AdminGuard)
  updateStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateReportStatusDto) {
    return this.moderation.updateReportStatus(BigInt(id), dto.status);
  }

  // ── 문의 ──
  @ApiOperation({ summary: '1:1 문의 접수' })
  @ApiResponse({ status: 201, type: InquiryResponseDto })
  @Post('inquiries')
  inquiry(@CurrentUser() u: AuthUser, @Body() dto: CreateInquiryDto) {
    return this.moderation.createInquiry(u.id, dto);
  }

  @ApiOperation({ summary: '내 문의 목록' })
  @ApiResponse({ status: 200, type: [InquiryResponseDto], description: '없으면 빈 배열' })
  @Get('inquiries/me')
  myInquiries(@CurrentUser() u: AuthUser) {
    return this.moderation.listMyInquiries(u.id);
  }
}
