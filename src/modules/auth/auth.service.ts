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
