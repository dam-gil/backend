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
import { SignupDto } from './dto/signup.dto';
import { LoginDto } from './dto/login.dto';
import { KakaoLoginDto } from './dto/kakao-login.dto';

export interface TokenPair {
  access: string;
  refresh: string;
}

// 현재 약관 버전 (변경 시 올리고 UserAgreement.version 에 기록)
const AGREEMENT_VERSION = '2026-07-12';
const REQUIRED_AGREEMENTS = ['terms', 'privacy', 'age14'] as const;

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

    return this.issueTokens(user.id);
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
    return this.issueTokens(user.id);
  }

  /**
   * 카카오 액세스 토큰 로그인/가입(결정 E). Passport 없이 TourApiService 와 동일하게
   * 순수 fetch 로 kapi.kakao.com/v2/user/me 를 직접 호출 — 이 프로젝트에 passport 의존성이 없음.
   * provider+providerId 로 find-or-create. 이메일은 카카오 동의 항목이라 항상 오지 않으므로
   * 실이메일에 의존하지 않고 계정을 식별하기 위한 합성 이메일(kakao_{id}@kakao.triplog.local)을 쓴다
   * — 실제 카카오 이메일과 우연히 같은 기존 로컬 계정이 있어도 자동 연동(계정 탈취 위험)하지 않기 위함.
   */
  async kakaoLogin(dto: KakaoLoginDto): Promise<TokenPair> {
    const profile = await this.fetchKakaoProfile(dto.accessToken);
    const providerId = String(profile.id);

    const existing = await this.prisma.user.findUnique({
      where: { provider_providerId: { provider: 'kakao', providerId } },
    });
    if (existing) {
      if (existing.deletedAt) {
        throw new UnauthorizedException({ code: 'ACCOUNT_DELETED', message: '삭제된 계정' });
      }
      return this.issueTokens(existing.id);
    }

    for (const k of REQUIRED_AGREEMENTS) {
      if (!dto.agreements?.[k]) {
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
      const rows = Object.entries(dto.agreements!)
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

    return this.issueTokens(user.id);
  }

  private async fetchKakaoProfile(accessToken: string): Promise<{
    id: number;
    kakao_account?: { profile?: { nickname?: string } };
    properties?: { nickname?: string };
  }> {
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

  async refresh(refreshToken: string): Promise<TokenPair> {
    let payload: { sub: string; typ?: string };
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
    return this.issueTokens(BigInt(payload.sub));
  }

  private async issueTokens(userId: bigint): Promise<TokenPair> {
    const secret = this.config.get<string>('JWT_SECRET');
    const accessTtl = Number(this.config.get('JWT_ACCESS_TTL')) || 900;
    const refreshTtl = Number(this.config.get('JWT_REFRESH_TTL')) || 1209600;
    const sub = userId.toString();

    const [access, refresh] = await Promise.all([
      this.jwt.signAsync({ sub, typ: 'access' }, { secret, expiresIn: accessTtl }),
      this.jwt.signAsync({ sub, typ: 'refresh' }, { secret, expiresIn: refreshTtl }),
    ]);
    return { access, refresh };
  }
}
