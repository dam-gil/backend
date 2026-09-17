import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from '../../common/auth/admin.guard';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import {
  CreateBlockDto,
  CreateInquiryDto,
  CreateReportDto,
  ListReportsQueryDto,
  ModerationActionDto,
  UpdateReportStatusDto,
} from './dto/moderation.dto';
import {
  AdminReportListResponseDto,
  BlockCreatedResponseDto,
  BlockItemDto,
  InquiryResponseDto,
  ModerationActionResponseDto,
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

  @ApiOperation({
    summary: '[운영자 전용] 신고함 목록 — 접수된 신고 조회(ADMIN_USER_IDS 만 통과)',
    description:
      '`status=open` 이 기본 운영 화면이다. 대상(다이어리/댓글/사용자)의 발췌·작성자·현재 숨김여부를 함께 준다 ' +
      '— 이미 지워졌거나 숨겨진 건은 target.exists / target.hidden 으로 구분해서 조치 없이 닫을 수 있다. ' +
      'total 을 항상 내려준다(미처리 건수 표시용).',
  })
  @ApiResponse({ status: 200, type: AdminReportListResponseDto })
  @Get('reports')
  @UseGuards(AdminGuard)
  listReports(@Query() query: ListReportsQueryDto) {
    return this.moderation.listReports(query);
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

  // ── 운영자 조치 (④ — 콘텐츠 숨김 / 사용자 정지) ──
  @ApiOperation({
    summary: '[운영자 전용] 다이어리 숨김 — 공개 노출 전면에서 제거',
    description:
      '작성자 본인 목록에는 남고(hiddenAt 동봉) 공개 목록·검색·피드·지도·좋아요/저장 목록·미디어에서 빠진다. ' +
      '작성자는 재게시(PATCH /trips/{id}/publish)로 되살릴 수 없다(409 CONTENT_HIDDEN). 멱등. ' +
      'reportId 를 주면 그 신고만 resolved 로 닫는다(안 주면 신고 상태는 그대로).',
  })
  @ApiParam({ name: 'id', description: '숨길 다이어리 id' })
  @ApiResponse({ status: 200, type: ModerationActionResponseDto })
  @ApiResponse({ status: 404, description: 'NOT_FOUND — 다이어리 없음', type: ErrorResponseDto })
  @Patch('admin/trips/:id/hide')
  @UseGuards(AdminGuard)
  hideTrip(@Param('id', ParseIntPipe) id: number, @Body() dto: ModerationActionDto) {
    return this.moderation.hideTrip(BigInt(id), dto);
  }

  @ApiOperation({ summary: '[운영자 전용] 다이어리 숨김 해제 — 오판 되돌리기(hide 와 대칭, 멱등)' })
  @ApiParam({ name: 'id', description: '숨김 해제할 다이어리 id' })
  @ApiResponse({ status: 200, type: ModerationActionResponseDto })
  @Patch('admin/trips/:id/unhide')
  @UseGuards(AdminGuard)
  unhideTrip(@Param('id', ParseIntPipe) id: number) {
    return this.moderation.unhideTrip(BigInt(id));
  }

  @ApiOperation({
    summary: '[운영자 전용] 댓글 숨김',
    description: '댓글 목록에서 빠지고 Trip.commentCount 도 함께 내려간다(개수/목록 불일치 방지). 멱등.',
  })
  @ApiParam({ name: 'id', description: '숨길 댓글 id' })
  @ApiResponse({ status: 200, type: ModerationActionResponseDto })
  @Patch('admin/comments/:id/hide')
  @UseGuards(AdminGuard)
  hideComment(@Param('id', ParseIntPipe) id: number, @Body() dto: ModerationActionDto) {
    return this.moderation.hideComment(BigInt(id), dto);
  }

  @ApiOperation({ summary: '[운영자 전용] 댓글 숨김 해제 — commentCount 도 되돌린다(hide 와 대칭, 멱등)' })
  @ApiParam({ name: 'id', description: '숨김 해제할 댓글 id' })
  @ApiResponse({ status: 200, type: ModerationActionResponseDto })
  @Patch('admin/comments/:id/unhide')
  @UseGuards(AdminGuard)
  unhideComment(@Param('id', ParseIntPipe) id: number) {
    return this.moderation.unhideComment(BigInt(id));
  }

  @ApiOperation({
    summary: '[운영자 전용] 사용자 정지 — 로그인 차단 + 토큰 무효화',
    description:
      'status=suspended + tokenVersion 증가 + refresh 토큰 전량 revoke. 이메일·카카오 로그인이 모두 401 ' +
      'ACCOUNT_SUSPENDED 로 막힌다. ⚠️ 이미 발급된 access 토큰은 만료(15분)까지 유효하다 — refresh 가 ' +
      '막혀 있어 그 뒤로는 재발급되지 않는다. 멱등.',
  })
  @ApiParam({ name: 'id', description: '정지할 사용자 id' })
  @ApiResponse({ status: 200, type: ModerationActionResponseDto })
  @ApiResponse({ status: 409, description: 'ACCOUNT_DELETED — 이미 탈퇴한 계정', type: ErrorResponseDto })
  @Patch('admin/users/:id/suspend')
  @UseGuards(AdminGuard)
  suspendUser(@Param('id', ParseIntPipe) id: number, @Body() dto: ModerationActionDto) {
    return this.moderation.suspendUser(BigInt(id), dto);
  }

  @ApiOperation({ summary: '[운영자 전용] 정지 해제 — status=active 복귀(토큰은 되살리지 않음, 재로그인 필요)' })
  @ApiParam({ name: 'id', description: '정지 해제할 사용자 id' })
  @ApiResponse({ status: 200, type: ModerationActionResponseDto })
  @Patch('admin/users/:id/unsuspend')
  @UseGuards(AdminGuard)
  unsuspendUser(@Param('id', ParseIntPipe) id: number) {
    return this.moderation.unsuspendUser(BigInt(id));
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
