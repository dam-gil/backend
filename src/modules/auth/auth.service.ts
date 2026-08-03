import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../prisma/prisma.service';
import { AGREEMENT_VERSION, REQUIRED_AGREEMENTS } from '../users/agreements.constants';
import { AgreementsDto, SignupDto } from './dto/signup.dto';
import { LoginDto } from './dto/login.dto';
import { KakaoLoginDto } from './dto/kakao-login.dto';

interface KakaoProfile {
  id: number;
  kakao_account?: { profile?: { nickname?: string } };
  properties?: { nickname?: string };
}

export interface TokenPair {
  access: string;
  refresh: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async signup(dto: SignupDto): Promise<TokenPair> {
    // 필수 약관 검증
    for (const k of REQUIRED_AGREEMENTS) {
      if (!dto.agreements?.[k]) {
        throw new BadRequestException({ code: 'AGREEMENT_REQUIRED', message: `필수 동의 누락: ${k}` });
      }
    }

    const exists = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (exists) throw new ConflictException({ code: 'EMAIL_TAKEN', message: '이미 가입된 이메일' });

    const passwordHash = await bcrypt.hash(dto.password, 10);

    // 사용자 + 빈 프로필 + 동의 이력을 한 트랜잭션으로
    const user = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: { email: dto.email, nickname: dto.nickname, passwordHash, provider: 'local' },
      });
      await tx.userProfile.create({ data: { userId: u.id } });
      const rows = Object.entries(dto.agreements)
        .filter(([, v]) => typeof v === 'boolean')
        .map(([docType, agreed]) => ({
          userId: u.id,
          docType,
          version: AGREEMENT_VERSION,
          agreed: agreed as boolean,
        }));
      await tx.userAgreement.createMany({ data: rows });
      return u;
    });

    return this.issueTokens(user.id, user.tokenVersion);
  }

  async login(dto: LoginDto): Promise<TokenPair> {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user || !user.passwordHash || user.deletedAt) {
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: '이메일 또는 비밀번호가 올바르지 않음' });
    }
    const ok = await bcrypt.compare(dto.password, user.passwordHash);
    if (!ok) {
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: '이메일 또는 비밀번호가 올바르지 않음' });
    }
    return this.issueTokens(user.id, user.tokenVersion);
  }

  /**
   * 카카오 액세스 토큰 로그인/가입(모바일 앱, SDK 로 이미 액세스 토큰을 들고 있는 경로 — 결정 E).
   * find-or-create + JWT 발급은 findOrCreateKakaoUser() 로 위임(07_NEXT_STEPS A-3: 서버 OAuth code 흐름과 공유).
   */
  async kakaoLogin(dto: KakaoLoginDto): Promise<TokenPair> {
    const profile = await this.fetchKakaoProfile(dto.accessToken);
    return this.findOrCreateKakaoUser(profile, dto.agreements);
  }

  /**
   * 카카오 서버 OAuth(authorization code) 로그인 — 브라우저 리다이렉트 흐름(07_NEXT_STEPS A-3).
   * code → 액세스 토큰 교환(kauth.kakao.com/oauth/token) → 프로필 조회 → find-or-create 는 위 토큰
   * 방식과 완전히 동일한 코드 경로(fetchKakaoProfile/findOrCreateKakaoUser 재사용, 중복 구현 없음).
   */
  async kakaoOAuthCallback(code: string, agreements?: Partial<AgreementsDto>): Promise<TokenPair> {
    const accessToken = await this.exchangeKakaoCode(code);
    const profile = await this.fetchKakaoProfile(accessToken);
    return this.findOrCreateKakaoUser(profile, agreements);
  }

  /**
   * 카카오 find-or-create + JWT 발급 — kakaoLogin(토큰 방식)과 kakaoOAuthCallback(서버 OAuth 방식)
   * 이 공유하는 핵심 로직(두 경로가 같은 사용자 정체성을 쓰게 하기 위해 여기 한 곳에만 존재).
   * 이메일은 카카오 동의 항목이라 항상 오지 않으므로 실이메일에 의존하지 않고 계정을 식별하기 위한
   * 합성 이메일(kakao_{id}@kakao.triplog.local)을 쓴다 — 실제 카카오 이메일과 우연히 같은 기존 로컬
   * 계정이 있어도 자동 연동(계정 탈취 위험)하지 않기 위함.
   */
  private async findOrCreateKakaoUser(profile: KakaoProfile, agreements?: Partial<AgreementsDto>): Promise<TokenPair> {
    const providerId = String(profile.id);

    const existing = await this.prisma.user.findUnique({
      where: { provider_providerId: { provider: 'kakao', providerId } },
    });
    if (existing) {
      if (existing.deletedAt) {
        throw new UnauthorizedException({ code: 'ACCOUNT_DELETED', message: '삭제된 계정' });
      }
      return this.issueTokens(existing.id, existing.tokenVersion);
    }

    // 신규 가입 — 이메일 가입과 동일 규칙: 필수 약관(terms/privacy/age14) 없으면 거부(자동 간주 없음).
    for (const k of REQUIRED_AGREEMENTS) {
      if (!agreements?.[k]) {
        throw new BadRequestException({ code: 'AGREEMENT_REQUIRED', message: `필수 동의 누락: ${k}` });
      }
    }

    const nickname = profile.kakao_account?.profile?.nickname || profile.properties?.nickname || `카카오사용자${providerId}`;
    const email = `kakao_${providerId}@kakao.triplog.local`;

    const user = await this.prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: { email, nickname, provider: 'kakao', providerId },
      });
      await tx.userProfile.create({ data: { userId: u.id } });
      const rows = Object.entries(agreements!)
        .filter(([, v]) => typeof v === 'boolean')
        .map(([docType, agreed]) => ({
          userId: u.id,
          docType,
          version: AGREEMENT_VERSION,
          agreed: agreed as boolean,
        }));
      await tx.userAgreement.createMany({ data: rows });
      return u;
    });

    return this.issueTokens(user.id, user.tokenVersion);
  }

  private async fetchKakaoProfile(accessToken: string): Promise<KakaoProfile> {
    let res: Response;
    try {
      res = await fetch('https://kapi.kakao.com/v2/user/me', {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) {
      throw new UnauthorizedException({ code: 'KAKAO_UPSTREAM', message: `카카오 프로필 조회 실패: ${(e as Error).message}` });
    }
    if (!res.ok) {
      throw new UnauthorizedException({ code: 'KAKAO_TOKEN_INVALID', message: '카카오 토큰이 유효하지 않음' });
    }
    return res.json();
  }

  /**
   * 인가 코드 → 액세스 토큰 교환(07_NEXT_STEPS A-3). client_secret 은 카카오 콘솔에서 "Client Secret 사용"을
   * 켰을 때만 검사되는데, 켰는지 여부를 코드가 알 방법이 없어서 설정돼 있으면 항상 같이 보낸다
   * (꺼져 있어도 무해 — 카카오가 그냥 무시함).
   */
  private async exchangeKakaoCode(code: string): Promise<string> {
    const clientId = this.config.get<string>('KAKAO_REST_KEY');
    const redirectUri = this.config.get<string>('KAKAO_REDIRECT_URI');
    const clientSecret = this.config.get<string>('KAKAO_CLIENT_SECRET');

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId ?? '',
      redirect_uri: redirectUri ?? '',
      code,
    });
    if (clientSecret) body.set('client_secret', clientSecret);

    let res: Response;
    try {
      res = await fetch('https://kauth.kakao.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) {
      throw new UnauthorizedException({ code: 'KAKAO_UPSTREAM', message: `카카오 토큰 교환 실패: ${(e as Error).message}` });
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new UnauthorizedException({ code: 'KAKAO_TOKEN_EXCHANGE_FAILED', message: `카카오 인가코드 교환 실패: ${detail.slice(0, 200)}` });
    }
    const json = (await res.json()) as { access_token?: string };
    if (!json.access_token) {
      throw new UnauthorizedException({ code: 'KAKAO_TOKEN_EXCHANGE_FAILED', message: '카카오 응답에 access_token 없음' });
    }
    return json.access_token;
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    let payload: { sub: string; typ?: string; ver?: number };
    try {
      payload = await this.jwt.verifyAsync(refreshToken, {
        secret: this.config.get<string>('JWT_SECRET'),
      });
    } catch {
      throw new UnauthorizedException({ code: 'INVALID_TOKEN', message: '리프레시 토큰이 유효하지 않음' });
    }
    if (payload.typ !== 'refresh') {
      throw new UnauthorizedException({ code: 'INVALID_TOKEN', message: '리프레시 토큰이 아님' });
    }

    // 갭#9 — 이전엔 서명만 확인하고 바로 재발급해서 (1) 로그아웃해도 예전 refresh 가 계속 살아있고
    // (2) 탈퇴한 계정의 refresh 로도 재발급이 계속 됐음. User 를 조회해서 둘 다 막는다.
    const user = await this.prisma.user.findUnique({ where: { id: BigInt(payload.sub) } });
    if (!user || user.deletedAt || user.status !== 'active') {
      throw new UnauthorizedException({ code: 'INVALID_TOKEN', message: '리프레시 토큰이 유효하지 않음' });
    }
    if (payload.ver !== user.tokenVersion) {
      throw new UnauthorizedException({ code: 'TOKEN_REVOKED', message: '로그아웃되어 만료된 토큰' });
    }
    return this.issueTokens(user.id, user.tokenVersion);
  }

  /** 로그아웃 — tokenVersion 증가로 그때까지 발급된 refresh 토큰 전부(모든 기기) 무효화. */
  async logout(userId: bigint): Promise<void> {
    await this.prisma.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } });
  }

  private async issueTokens(userId: bigint, tokenVersion: number): Promise<TokenPair> {
    const secret = this.config.get<string>('JWT_SECRET');
    const accessTtl = Number(this.config.get('JWT_ACCESS_TTL')) || 900;
    const refreshTtl = Number(this.config.get('JWT_REFRESH_TTL')) || 1209600;
    const sub = userId.toString();

    const [access, refresh] = await Promise.all([
      this.jwt.signAsync({ sub, typ: 'access' }, { secret, expiresIn: accessTtl }),
      this.jwt.signAsync({ sub, typ: 'refresh', ver: tokenVersion }, { secret, expiresIn: refreshTtl }),
    ]);
    return { access, refresh };
  }
}
