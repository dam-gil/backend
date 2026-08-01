import { Body, Controller, Delete, Get, Patch, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { UpdateAgreementsDto } from './dto/agreements.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { UpdateProfileDto } from './dto/profile.dto';
import { UsersService } from './users.service';

// 실제 경로: /api/v1/users/me ...  (모두 인증 필요)
@ApiTags('users')
@ApiBearerAuth('access-token')
@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.users.me(user.id);
  }

  @Patch('me')
  updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto) {
    return this.users.updateMe(user.id, dto);
  }

  @Put('me/profile')
  updateProfile(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.users.updateProfile(user.id, dto);
  }

  @Get('me/agreements')
  getAgreements(@CurrentUser() user: AuthUser) {
    return this.users.getAgreements(user.id);
  }

  @Patch('me/agreements')
  updateAgreements(@CurrentUser() user: AuthUser, @Body() dto: UpdateAgreementsDto) {
    return this.users.updateAgreements(user.id, dto);
  }

  @Get('me/agreements/history')
  getAgreementHistory(@CurrentUser() user: AuthUser) {
    return this.users.getAgreementHistory(user.id);
  }

  @Delete('me')
  deleteAccount(@CurrentUser() user: AuthUser) {
    return this.users.deleteAccount(user.id);
  }
}
