import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { AuthUser } from './jwt-auth.guard';

/**
 * 운영자 전용 가드. JwtAuthGuard 뒤에 배치(req.user 필요).
 * `.env` ADMIN_USER_IDS(쉼표구분 사용자 id) 에 포함된 사용자만 통과.
 * 미설정 시 운영자 없음 → 전부 403 (안전 기본값).
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const uid = req.user?.id;
    const ids = (this.config.get<string>('ADMIN_USER_IDS') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (uid != null && ids.includes(uid.toString())) return true;
    throw new ForbiddenException({ code: 'FORBIDDEN', message: '운영자 권한이 필요함' });
  }
}
