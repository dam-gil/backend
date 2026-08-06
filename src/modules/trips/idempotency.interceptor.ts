import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * TR-BE-014 흡수(P6) — Idempotency-Key 헤더 기반 응답 캐시(여행기록 담당 middleware/idempotency.js 이식).
 * 헤더 없으면 그냥 통과(필수 아님). scope="METHOD route경로"로 엔드포인트별 네임스페이스 분리,
 * 실제 dedup 키는 `scope:userId:헤더값`. 동시 재시도가 캐시 조회(먼저 실행)를 둘 다 놓치는
 * 레이스는 idempotency_keys.idemKey UNIQUE 제약의 P2002 위반으로 걸러서 무시(응답은 각자 이미
 * 나갔으므로 재전송 불필요 — 실제 중복 "행" 방지는 TripItem.clientKey 쪽 별도 안전망 담당).
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  constructor(private readonly prisma: PrismaService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest();
    const rawKey = req.headers['idempotency-key'] as string | undefined;
    const userId: bigint | undefined = req.user?.id;
    if (!rawKey || !userId) return next.handle();

    const scope = `${req.method} ${req.route?.path ?? req.path}`;
    const idemKey = `${scope}:${userId}:${rawKey}`;

    const existing = await this.prisma.idempotencyKey.findUnique({ where: { idemKey } });
    if (existing) {
      const res = context.switchToHttp().getResponse();
      res.status(existing.statusCode);
      return of(existing.responseBody);
    }

    return next.handle().pipe(
      tap((body) => {
        const res = context.switchToHttp().getResponse();
        this.prisma.idempotencyKey
          .create({ data: { idemKey, userId, statusCode: res.statusCode, responseBody: body as Prisma.InputJsonValue } })
          .catch((e: unknown) => {
            // P2002 = 동시 재시도 레이스(둘 다 캐시 미스 후 거의 동시에 저장 시도) — 응답은 이미
            // 나갔으니 무시. 그 외 에러는 캐시 저장 실패일 뿐 본 응답을 막지 않음(가용성 우선).
            if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) {
              this.logger.warn(`캐시 저장 실패(무시): ${(e as Error).message}`);
            }
          });
      }),
    );
  }
}
