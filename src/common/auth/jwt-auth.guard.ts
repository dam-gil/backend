import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';

export interface AuthUser {
  id: bigint;
}

/** Authorization: Bearer <access> 검증 → req.user = { id } */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: '인증 토큰 없음' });
    }
    const token = header.slice(7);
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string; typ?: string }>(token, {
        secret: this.config.get<string>('JWT_SECRET'),
      });
      if (payload.typ === 'refresh') throw new Error('refresh token used as access');
      req.user = { id: BigInt(payload.sub) };
      return true;
    } catch {
      throw new UnauthorizedException({ code: 'UNAUTHORIZED', message: '토큰이 유효하지 않음' });
    }
  }
}
