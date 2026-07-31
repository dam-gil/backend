import { randomUUID } from 'crypto';
import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { logStructured } from './log-format';

// requestId를 req에 심어서 에러 필터(all-exceptions.filter.ts)가 같은 값을 읽어 상관관계를
// 맞출 수 있게 한다 — 이 프로젝트는 전역 Express.Request 타입 확장(.d.ts) 없이 필요한
// 곳마다 로컬 인터섹션 타입을 쓰는 방식(jwt-auth.guard.ts와 동일 스타일)이라 그대로 따름.
export interface RequestWithId extends Request {
  requestId?: string;
  user?: { id: bigint };
}

// 인프라 프로브(헬스체크 등)가 매우 자주 찔러서, 매번 access log를 남기면 소음만 커진다.
// 이 경로는 완전히 끄는 대신 debug 레벨로만 낮춰서, 필요할 때(로그 레벨 조정)만 보이게 한다.
const QUIET_PATHS = new Set(['/health']);

/**
 * 모든 요청의 method/path/statusCode/응답시간(ms)/requestId/(인증 시) userId를 구조화 로그로
 * 남기는 전역 미들웨어. 인터셉터가 아니라 미들웨어인 이유: `res.on('finish')`로 실제 응답이
 * 나간 뒤의 **최종** statusCode를 읽을 수 있어서(에러 필터가 상태코드를 바꾸는 경우 포함),
 * 라우트에 아예 안 걸리는 요청(404 등)도 놓치지 않는다.
 */
@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  use(req: RequestWithId, res: Response, next: NextFunction): void {
    const requestId = (req.headers['x-request-id'] as string | undefined) || randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const startedAtNs = process.hrtime.bigint();

    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAtNs) / 1e6;
      const status = res.statusCode;
      const isQuiet = QUIET_PATHS.has(req.path);

      const level = isQuiet ? 'debug' : status >= 500 ? 'error' : status >= 400 ? 'warn' : 'log';

      logStructured(this.logger, level, 'http_request', {
        requestId,
        method: req.method,
        path: req.path,
        statusCode: status,
        responseTimeMs: Math.round(durationMs * 100) / 100,
        userId: req.user?.id !== undefined ? req.user.id.toString() : undefined,
      });
    });

    next();
  }
}
