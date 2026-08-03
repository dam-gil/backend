import { ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  ThrottlerGuard,
  ThrottlerLimitDetail,
  ThrottlerModuleOptions,
  ThrottlerStorage,
  InjectThrottlerOptions,
  InjectThrottlerStorage,
} from '@nestjs/throttler';

/**
 * AI-SRV-013 — 표준 ThrottlerGuard 를 두 가지만 오버라이드:
 *  1) getTracker: 인증 사용자는 userId, 비인증은 IP. JwtAuthGuard 는 라우트 레벨 가드라 이
 *     가드(APP_GUARD, 전역)보다 나중에 실행될 수 있어 req.user 를 못 믿는다 — 그래서 Authorization
 *     헤더의 JWT 를 직접(서명 검증 없이, decode 만) 읽어 sub 를 꺼낸다. 위조된 토큰이어도 트래커
 *     키만 잘못 잡힐 뿐 실제 인가는 JwtAuthGuard 가 별도로 검증하므로 보안 구멍이 아니다.
 *  2) throwThrottlingException: 표준 에러 포맷({error:{code,message,detail}})에 맞춰
 *     RATE_LIMITED 코드 + detail.retryAfterSec 를 채우고, 표준 `Retry-After` 헤더도 태그(이름) 없이
 *     항상 세팅(기본 가드는 tier 이름을 접미사로 붙여서 'burst' tier 가 걸리면 Retry-After-burst 로만
 *     나가 표준 헤더가 비는 문제가 있었음).
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly jwt: JwtService,
  ) {
    super(options, storageService, reflector);
  }

  protected async getTracker(req: Record<string, any>): Promise<string> {
    const auth = req.headers?.authorization as string | undefined;
    if (auth?.startsWith('Bearer ')) {
      try {
        const payload = this.jwt.decode(auth.slice(7)) as { sub?: string } | null;
        if (payload?.sub) return `user:${payload.sub}`;
      } catch {
        /* 디코딩 실패 시 IP 로 폴백 */
      }
    }
    return `ip:${req.ip}`;
  }

  protected async throwThrottlingException(context: ExecutionContext, detail: ThrottlerLimitDetail): Promise<void> {
    const res = context.switchToHttp().getResponse();
    const retryAfterSec = Math.max(1, detail.timeToBlockExpire > 0 ? detail.timeToBlockExpire : detail.timeToExpire);
    res.setHeader('Retry-After', retryAfterSec); // tier 이름 접미사 없이 표준 헤더로 항상 세팅
    throw new HttpException(
      { code: 'RATE_LIMITED', message: '요청이 너무 많습니다. 잠시 후 다시 시도해주세요.', detail: { retryAfterSec } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
