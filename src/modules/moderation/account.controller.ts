import { Controller, Delete, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { AccountService } from './account.service';

// 계정 + 데이터 삭제 (앱스토어 게이트) — DELETE /users/me 와 동일 동작(둘 다 지원)
@ApiTags('account')
@ApiBearerAuth('access-token')
@Controller('account')
@UseGuards(JwtAuthGuard)
export class AccountController {
  constructor(private readonly account: AccountService) {}

  @ApiOperation({ summary: '회원탈퇴 — 개인정보 비식별 + 콘텐츠·미디어 하드삭제(신고 기록만 분리보관). DELETE /users/me 와 동일' })
  @Delete()
  deleteAccount(@CurrentUser() u: AuthUser) {
    return this.account.deleteAccount(u.id);
  }
}
