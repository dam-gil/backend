import { randomUUID } from 'crypto';
import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Post, Query, Redirect, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags, ApiQuery } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { AUTH_BURST_LIMIT, AUTH_BURST_TTL_MS } from '../../common/throttling/throttle.config';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { CacheService } from '../../common/cache/cache.service';
import { AuthService } from './auth.service';
import { SignupDto } from './dto/signup.dto';
import { LoginDto, RefreshDto } from './dto/login.dto';
import { LogoutDto } from './dto/logout.dto';
import { KakaoLoginDto, KakaoOAuthLoginQueryDto } from './dto/kakao-login.dto';
import { LogoutResponseDto, TokenPairDto } from './dto/auth-response.dto';

const KAKAO_OAUTH_STATE_TTL_SEC = 600; // 브라우저로 카카오 로그인·동의 화면을 오가는 동안의 여유(10분)

// 실제 경로: /api/v1/auth/*
// AI-SRV-013 — 완전 면제는 아니지만(로그인은 자체가 무차별대입 공격 표적), 이중클릭·프론트 자동
// 재발급 재시도가 burst 에 안 걸리게 완화(default 60/60s 는 그대로 — 로그인 시연에 충분).
@Throttle({ burst: { limit: AUTH_BURST_LIMIT, ttl: AUTH_BURST_TTL_MS } })
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
    private readonly cache: CacheService,
  ) {}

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

  @ApiOperation({ summary: '[모바일 앱용] 카카오 액세스 토큰으로 로그인/가입(find-or-create) — SDK 로 이미 토큰을 받은 경로' })
  @ApiResponse({ status: 201, type: TokenPairDto })
  @ApiResponse({ status: 401, description: '카카오 토큰 무효/삭제된 계정', type: ErrorResponseDto })
  @Post('kakao')
  kakaoLogin(@Body() dto: KakaoLoginDto) {
    return this.auth.kakaoLogin(dto);
  }

  @ApiOperation({
    summary: '[브라우저용] 카카오 로그인 시작 — 카카오 인가 화면으로 302 리다이렉트',
    description:
      '신규가입일 때만 필요한 필수 약관 동의를 쿼리파라미터로 받음(리다이렉트라 body 가 없어서) — ' +
      '예: /auth/kakao/login?terms=true&privacy=true&age14=true . 이미 가입된 카카오 사용자는 ' +
      '파라미터 없이 이 URL만 방문하면 됨. 동의값은 짧은 시간(10분) 동안 서버(Redis)에 보관했다가 ' +
      'callback 에서 1회용으로 꺼내 씀(재사용 불가).',
  })
  @ApiResponse({ status: 302, description: '카카오 인가 화면(kauth.kakao.com)으로 리다이렉트' })
  @Get('kakao/login')
  @Redirect()
  async kakaoLoginRedirect(@Query() query: KakaoOAuthLoginQueryDto) {
    const clientId = this.config.get<string>('KAKAO_REST_KEY');
    const redirectUri = this.config.get<string>('KAKAO_REDIRECT_URI');
    if (!clientId || !redirectUri) {
      throw new BadRequestException({ code: 'CONFIG', message: 'KAKAO_REST_KEY 또는 KAKAO_REDIRECT_URI 설정 안 됨' });
    }

    const state = randomUUID();
    await this.cache.set(`kakao:oauth:state:${state}`, { agreements: query }, KAKAO_OAUTH_STATE_TTL_SEC);

    const url = new URL('https://kauth.kakao.com/oauth/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', state);
    return { url: url.toString() };
  }

  @ApiOperation({
    summary: '[브라우저용] 카카오 로그인 콜백 — code 를 토큰으로 교환해 JWT 발급',
    description: '프론트가 아직 없어 리다이렉트 대신 JWT 를 그대로 JSON 으로 반환(프론트 생기면 그쪽 페이지로 리다이렉트하는 방식으로 바꿀 예정).',
  })
  @ApiResponse({ status: 200, type: TokenPairDto })
  @ApiResponse({ status: 400, description: 'code 없음/state 만료·무효/카카오 인가 거부(error 파라미터)', type: ErrorResponseDto })
  @ApiResponse({ status: 401, description: '토큰 교환 실패/프로필 조회 실패/필수 약관 미동의', type: ErrorResponseDto })
  @ApiQuery({ name: 'code', required: false, description: '카카오가 돌려준 인가 코드. 정상 흐름에서는 항상 존재한다' })
  @ApiQuery({ name: 'state', required: false, description: '로그인 진입 때 서버가 발급한 state — 위조·재사용 방지용이며 만료되면 400' })
  @ApiQuery({ name: 'error', required: false, description: '사용자가 카카오 동의를 거부했을 때 카카오가 실어 보내는 오류 코드' })
  @Get('kakao/callback')
  async kakaoCallback(@Query('code') code?: string, @Query('state') state?: string, @Query('error') error?: string) {
    if (error) {
      throw new BadRequestException({ code: 'KAKAO_OAUTH_ERROR', message: `카카오 인가가 거부되었거나 오류(${error})` });
    }
    if (!code) {
      throw new BadRequestException({ code: 'VALIDATION', message: 'code 파라미터 없음' });
    }

    const cached = state ? await this.cache.takeOnce<{ agreements?: KakaoOAuthLoginQueryDto }>(`kakao:oauth:state:${state}`) : null;
    return this.auth.kakaoOAuthCallback(code, cached?.agreements);
  }

  @ApiOperation({
    summary: '로그아웃 — MP-BE-021: scope 생략 시 all_devices(기존과 동일). current_device는 refreshToken 필요',
    description: 'current_device: 이 refreshToken 세션만 로그아웃, 다른 기기는 유지. all_devices: 전체 기기 로그아웃',
  })
  @ApiResponse({ status: 200, type: LogoutResponseDto })
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @UseGuards(JwtAuthGuard)
  logout(@CurrentUser() user: AuthUser, @Body() dto: LogoutDto) {
    return this.auth.logout(user.id, dto);
  }
}
