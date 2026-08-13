import { Controller, Delete, Get, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { AccountService } from './account.service';
import { AccountDeletionJobDto, AccountDeletionPreviewDto } from './dto/account-deletion-response.dto';

// 계정 + 데이터 삭제 (앱스토어 게이트) — DELETE /users/me 와 동일 동작(둘 다 지원)
@ApiTags('account')
@ApiBearerAuth('access-token')
@Controller('account')
@UseGuards(JwtAuthGuard)
export class AccountController {
  constructor(private readonly account: AccountService) {}

  @ApiOperation({ summary: '탈퇴 미리보기 — 무엇이 삭제/변경되는지 안내만(실제 삭제 없음) — MP-BE-022' })
  @ApiResponse({ status: 200, type: AccountDeletionPreviewDto })
  @Get('deletion/preview')
  previewDeletion(@CurrentUser() u: AuthUser) {
    return this.account.previewDeletion(u.id);
  }

  @ApiOperation({ summary: '회원탈퇴 확정 — 개인정보 비식별 + 콘텐츠·미디어 하드삭제(신고 기록만 분리보관). DELETE /users/me 와 동일' })
  @ApiResponse({ status: 200, type: AccountDeletionJobDto })
  @Delete()
  deleteAccount(@CurrentUser() u: AuthUser) {
    return this.account.deleteAccount(u.id);
  }

  @ApiOperation({ summary: '탈퇴 진행 상태 조회 — MP-BE-024' })
  @ApiResponse({ status: 200, type: AccountDeletionJobDto })
  @Get('deletion/status')
  getDeletionStatus(@CurrentUser() u: AuthUser) {
    return this.account.getDeletionStatus(u.id);
  }

  @ApiOperation({ summary: '탈퇴 중 실패한 target만 재시도 — MP-BE-024' })
  @ApiResponse({ status: 200, type: AccountDeletionJobDto })
  @HttpCode(HttpStatus.OK) // 자원 생성이 아니라 기존 job에 대한 재시도 액션 — 201 대신 200
  @Post('deletion/retry')
  retryDeletion(@CurrentUser() u: AuthUser) {
    return this.account.retryDeletion(u.id);
  }
}
