import { Controller, Delete, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { AccountService } from './account.service';

// 계정 + 데이터 삭제 (앱스토어 게이트)
@ApiTags('account')
@ApiBearerAuth('access-token')
@Controller('account')
@UseGuards(JwtAuthGuard)
export class AccountController {
  constructor(private readonly account: AccountService) {}

  @Delete()
  deleteAccount(@CurrentUser() u: AuthUser) {
    return this.account.deleteAccount(u.id);
  }
}
