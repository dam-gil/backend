import { Body, Controller, Delete, Get, Patch, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { UpdateAgreementsDto } from './dto/agreements.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { UpdateProfileDto } from './dto/profile.dto';
import { UsersService } from './users.service';
import { AgreementDto, DeleteAccountResponseDto, MeResponseDto, UserProfileDto } from './dto/user-response.dto';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';

// 실제 경로: /api/v1/users/me ...  (모두 인증 필요)
@ApiTags('users')
@ApiBearerAuth('access-token')
@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @ApiOperation({ summary: '내 정보 + 취향 프로필 조회' })
  @ApiResponse({ status: 200, type: MeResponseDto })
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.users.me(user.id);
  }

  @ApiOperation({ summary: '닉네임 등 User 본체 수정' })
  @ApiResponse({ status: 200, type: MeResponseDto })
  @Patch('me')
  updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto) {
    return this.users.updateMe(user.id, dto);
  }

  @ApiOperation({ summary: '온보딩/취향 프로필 upsert(travelStyles·wishAreas 등)' })
  @ApiResponse({ status: 200, type: UserProfileDto })
  @Put('me/profile')
  updateProfile(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.users.updateProfile(user.id, dto);
  }

  @ApiOperation({ summary: '항목별 현재 동의 상태(docType 별 최신 1건씩)' })
  @ApiResponse({ status: 200, type: [AgreementDto] })
  @Get('me/agreements')
  getAgreements(@CurrentUser() user: AuthUser) {
    return this.users.getAgreements(user.id);
  }

  @ApiOperation({ summary: '동의 항목 변경 — 항상 새 이력 row 로 append(필수 약관 철회는 400)' })
  @ApiResponse({ status: 200, type: [AgreementDto], description: '변경 후 현재 동의 상태(getAgreements 와 동일 모양)' })
  @ApiResponse({ status: 400, description: '알 수 없는 항목 또는 필수 약관 철회 시도(AGREEMENT_REQUIRED_CANNOT_WITHDRAW)', type: ErrorResponseDto })
  @Patch('me/agreements')
  updateAgreements(@CurrentUser() user: AuthUser, @Body() dto: UpdateAgreementsDto) {
    return this.users.updateAgreements(user.id, dto);
  }

  @ApiOperation({ summary: '동의 변경 이력 전체(append-only, 최신순)' })
  @ApiResponse({ status: 200, type: [AgreementDto] })
  @Get('me/agreements/history')
  getAgreementHistory(@CurrentUser() user: AuthUser) {
    return this.users.getAgreementHistory(user.id);
  }

  @ApiOperation({ summary: '회원탈퇴 — 개인정보 비식별 + 콘텐츠·미디어 하드삭제(신고 기록만 분리보관)' })
  @ApiResponse({ status: 200, type: DeleteAccountResponseDto })
  @Delete('me')
  deleteAccount(@CurrentUser() user: AuthUser) {
    return this.users.deleteAccount(user.id);
  }
}
