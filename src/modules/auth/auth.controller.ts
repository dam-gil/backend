import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { AUTH_BURST_LIMIT, AUTH_BURST_TTL_MS } from '../../common/throttling/throttle.config';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { AuthService } from './auth.service';
import { SignupDto } from './dto/signup.dto';
import { LoginDto, RefreshDto } from './dto/login.dto';
import { KakaoLoginDto } from './dto/kakao-login.dto';
import { TokenPairDto } from './dto/auth-response.dto';

// 실제 경로: /api/v1/auth/*
// AI-SRV-013 — 완전 면제는 아니지만(로그인은 자체가 무차별대입 공격 표적), 이중클릭·프론트 자동
// 재발급 재시도가 burst 에 안 걸리게 완화(default 60/60s 는 그대로 — 로그인 시연에 충분).
@Throttle({ burst: { limit: AUTH_BURST_LIMIT, ttl: AUTH_BURST_TTL_MS } })
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @ApiOperation({ summary: '회원가입 — 이메일/비번+필수 약관 동의. 성공 시 바로 로그인 상태(토큰 발급)' })
  @ApiResponse({ status: 201, type: TokenPairDto })
  @ApiResponse({ status: 400, description: '필수 약관 미동의(AGREEMENT_REQUIRED)', type: ErrorResponseDto })
  @ApiResponse({ status: 409, description: '이미 가입된 이메일(EMAIL_TAKEN)', type: ErrorResponseDto })
  @Post('signup')
  signup(@Body() dto: SignupDto) {
    return this.auth.signup(dto);
  }

  @ApiOperation({ summary: '이메일/비번 로그인' })
  @ApiResponse({ status: 201, type: TokenPairDto })
  @ApiResponse({ status: 401, description: '이메일 또는 비밀번호 불일치(INVALID_CREDENTIALS)', type: ErrorResponseDto })
  @Post('login')
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @ApiOperation({ summary: 'refresh 토큰으로 access(+refresh) 재발급' })
  @ApiResponse({ status: 201, type: TokenPairDto })
  @ApiResponse({ status: 401, description: '토큰 만료/위조/로그아웃됨(INVALID_TOKEN·TOKEN_REVOKED)', type: ErrorResponseDto })
  @Post('refresh')
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @ApiOperation({ summary: '카카오 액세스 토큰으로 로그인/가입(find-or-create)' })
  @ApiResponse({ status: 201, type: TokenPairDto })
  @ApiResponse({ status: 401, description: '카카오 토큰 무효/삭제된 계정', type: ErrorResponseDto })
  @Post('kakao')
  kakaoLogin(@Body() dto: KakaoLoginDto) {
    return this.auth.kakaoLogin(dto);
  }

  @ApiOperation({ summary: '로그아웃 — 발급된 모든 기기의 refresh 토큰 무효화(tokenVersion 증가)' })
  @ApiResponse({ status: 204, description: '본문 없음' })
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @UseGuards(JwtAuthGuard)
  async logout(@CurrentUser() user: AuthUser) {
    await this.auth.logout(user.id);
  }
}
