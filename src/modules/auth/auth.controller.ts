import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { AUTH_BURST_LIMIT, AUTH_BURST_TTL_MS } from '../../common/throttling/throttle.config';
import { AuthService } from './auth.service';
import { SignupDto } from './dto/signup.dto';
import { LoginDto, RefreshDto } from './dto/login.dto';
import { KakaoLoginDto } from './dto/kakao-login.dto';

// 실제 경로: /api/v1/auth/*
// AI-SRV-013 — 완전 면제는 아니지만(로그인은 자체가 무차별대입 공격 표적), 이중클릭·프론트 자동
// 재발급 재시도가 burst 에 안 걸리게 완화(default 60/60s 는 그대로 — 로그인 시연에 충분).
@Throttle({ burst: { limit: AUTH_BURST_LIMIT, ttl: AUTH_BURST_TTL_MS } })
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('signup')
  signup(@Body() dto: SignupDto) {
    return this.auth.signup(dto);
  }

  @Post('login')
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @Post('refresh')
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @Post('kakao')
  kakaoLogin(@Body() dto: KakaoLoginDto) {
    return this.auth.kakaoLogin(dto);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @UseGuards(JwtAuthGuard)
  async logout(@CurrentUser() user: AuthUser) {
    await this.auth.logout(user.id);
  }
}
