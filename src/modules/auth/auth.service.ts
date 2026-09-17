import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHash, randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { isLoginAllowed } from '../users/users.constants';
import { AGREEMENT_VERSION, REQUIRED_AGREEMENTS } from '../users/agreements.constants';
import { AgreementsDto, SignupDto } from './dto/signup.dto';
import { LoginDto } from './dto/login.dto';
import { KakaoLoginDto } from './dto/kakao-login.dto';
import { LogoutDto } from './dto/logout.dto';
import { assertNicknameAvailable } from '../users/nickname.guard';

/** 원문 저장 금지 — refresh 토큰 문자열의 sha256 해시만 RefreshToken.tokenHash 에 보관. */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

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

    // 닉네임은 활성 유저 사이에서 유일해야 한다(DB 부분 유니크 인덱스의 앱레벨 사전검사).
    await assertNicknameAvailable(this.prisma, dto.nickname);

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

  /**
   * 정지 계정 로그인 차단(④). 401 인 이유: 403 은 "인증은 됐지만 권한이 없다" 라서 로그인 실패에
   * 안 맞는다 — 기존 INVALID_CREDENTIALS/ACCOUNT_DELETED 와 같은 401 계열로 맞춘다.
   * 코드를 따로 주는 건 앱이 "비밀번호가 틀렸다" 대신 정지 안내를 띄울 수 있어야 하기 때문이다.
   */
  private assertNotSuspended(status: string): void {
    if (!isLoginAllowed(status)) {
      throw new UnauthorizedException({
        code: 'ACCOUNT_SUSPENDED',
        message: '이용이 정지된 계정입니다. 문의하기로 이의를 접수해주세요.',
      });
    }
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
    // ④ 운영자 정지(2026-09-17) — 예전엔 `deletedAt` 만 봐서 **정지 계정이 그대로 로그인됐다**
    // (refresh() 는 status 를 보는데 login() 은 안 봐서 갈렸다). 비밀번호 확인 뒤에 검사하는 건
    // 의도적이다 — 검사 순서를 앞당기면 비밀번호를 몰라도 "이 이메일은 정지됨"을 알 수 있어
    // 계정 존재 여부가 새어나간다.
    this.assertNotSuspended(user.status);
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
      // ④ — 카카오 경로도 같은 구멍이 있었다. kakaoLogin(앱 SDK)·kakaoOAuthCallback(서버 OAuth)
      // 둘 다 이 함수를 지나므로 여기 한 곳에서 막으면 두 진입점이 함께 닫힌다.
      this.assertNotSuspended(existing.status);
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
    // isLoginAllowed — status 판정을 users.constants 단일 소스로 수렴(④). 동작은 종전과 동일.
    if (!user || user.deletedAt || !isLoginAllowed(user.status)) {
      throw new UnauthorizedException({ code: 'INVALID_TOKEN', message: '리프레시 토큰이 유효하지 않음' });
    }
    if (payload.ver !== user.tokenVersion) {
      throw new UnauthorizedException({ code: 'TOKEN_REVOKED', message: '로그아웃되어 만료된 토큰' });
    }

    // MP-BE-021 흡수(P5) — 기존 체크(서명·typ·유저 active·tokenVersion)는 전부 위 그대로, 여기에
    // RefreshToken row 유효성(존재+미revoke+미만료)만 AND로 추가. 이 도입 이전에 발급된 refresh
    // 토큰은 대응 row가 없어 여기서 막힘(하위호환 — 강제 재로그인, 설계안 §4).
    const tokenHash = hashToken(refreshToken);
    const tokenRow = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!tokenRow || tokenRow.userId !== user.id || tokenRow.revokedAt || tokenRow.expiresAt <= new Date()) {
      throw new UnauthorizedException({ code: 'TOKEN_REVOKED', message: '로그아웃되어 만료된 토큰' });
    }

    // in-place 갱신(같은 row) — 회전 안 함(설계안 §2): 매 refresh마다 새 row가 쌓이지 않고, 이
    // 세션(row) 하나가 CURRENT_DEVICE 로그아웃의 대상으로 refresh 여러 번 이후에도 안정적으로 유지.
    return this.issueTokens(user.id, user.tokenVersion, tokenRow.id);
  }

  /**
   * MP-BE-021 흡수(P5) — scope 생략 시 기존과 동일하게 all_devices(하위호환, §"지킬 것" auth 무회귀).
   * current_device: 이 요청에 실린 refreshToken 하나의 row만 revoke — 다른 세션(row)은 tokenVersion도
   * 안 바뀌고 그 row도 안 건드리므로 그대로 살아있음.
   * all_devices: 기존 그대로 tokenVersion++(모든 세션이 이걸로 이미 막힘) + 전체 row revoke(일관성,
   * 이중 방어 — 없어도 tokenVersion 체크가 이미 막지만 row 상태도 정확하게 맞춰둠).
   */
  async logout(userId: bigint, dto: LogoutDto): Promise<{ success: true; scope: string }> {
    const scope = dto.scope ?? 'all_devices';
    if (scope === 'current_device') {
      const tokenHash = hashToken(dto.refreshToken!);
      await this.prisma.refreshToken.updateMany({
        where: { userId, tokenHash, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    } else {
      await this.prisma.$transaction([
        this.prisma.user.update({ where: { id: userId }, data: { tokenVersion: { increment: 1 } } }),
        this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
      ]);
    }
    return { success: true, scope };
  }

  /**
   * replaceRowId 를 주면(=refresh() 경로) 기존 RefreshToken row를 in-place 갱신, 안 주면(=신규
   * 로그인/가입) 새 row를 생성 — signup/login/kakao/refresh 전부 이 메서드 하나만 거치므로 어느
   * 경로든 RefreshToken row 누락 없이 항상 같이 생성/갱신됨(설계안 §1).
   */
  private async issueTokens(userId: bigint, tokenVersion: number, replaceRowId?: bigint): Promise<TokenPair> {
    const secret = this.config.get<string>('JWT_SECRET');
    const accessTtl = Number(this.config.get('JWT_ACCESS_TTL')) || 900;
    const refreshTtl = Number(this.config.get('JWT_REFRESH_TTL')) || 1209600;
    const sub = userId.toString();

    // jti(발급마다 랜덤) — 없으면 refresh 페이로드가 {sub,typ,ver,iat,exp} 로 전부 결정론적이라,
    // 같은 유저가 **같은 초에** 두 번 발급받으면(가입 직후 로그인, 두 기기 동시 로그인, 프론트 자동
    // 재발급 재시도 등) iat 까지 같아져서 토큰 문자열이 완전히 동일해진다 → 같은 sha256 →
    // refresh_tokens.tokenHash UNIQUE 위반 → 409 CONFLICT 로 로그인이 실패했다(MP-BE-021 P5 실배포 버그).
    // access 는 DB 유니크 제약이 없어 굳이 안 넣는다(검증 로직도 typ 만 보므로 무영향).
    const [access, refresh] = await Promise.all([
      this.jwt.signAsync({ sub, typ: 'access' }, { secret, expiresIn: accessTtl }),
      this.jwt.signAsync({ sub, typ: 'refresh', ver: tokenVersion, jti: randomUUID() }, { secret, expiresIn: refreshTtl }),
    ]);

    const tokenHash = hashToken(refresh);
    const expiresAt = new Date(Date.now() + refreshTtl * 1000);
    if (replaceRowId != null) {
      await this.prisma.refreshToken.update({ where: { id: replaceRowId }, data: { tokenHash, expiresAt, revokedAt: null } });
    } else {
      await this.prisma.refreshToken.create({ data: { userId, tokenHash, expiresAt } });
    }

    return { access, refresh };
  }
}
