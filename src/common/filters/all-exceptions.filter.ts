import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';
import { Prisma } from '@prisma/client';
import { TourApiError } from '../../integrations/tour-api/tour-api.service';
import { logStructured } from '../logging/log-format';
import { RequestWithId } from '../logging/request-logger.middleware';

/**
 * 표준 에러 응답으로 통일 (docs/04_BACKEND_DESIGN §7):
 *   { "error": { "code": "...", "message": "...", "detail": null } }
 *
 * COM-SRV-005: 응답을 내려주는 것과 별개로, 모든 에러를 구조화 로그로 남긴다 — requestId로
 * request-logger.middleware.ts가 남긴 접근 로그와 상관관계를 맞출 수 있고, 스택트레이스까지
 * 같이 남아서 로그만 보고 원인 추적이 가능하다.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exception');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<RequestWithId>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL';
    let message = '알 수 없는 오류';
    let detail: unknown = null;

    if (exception instanceof TourApiError) {
      status = exception.code === 'CONFIG' ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.BAD_GATEWAY;
      code = exception.code === 'CONFIG' ? 'CONFIG' : 'TOUR_UPSTREAM';
      message = exception.message;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === 'string') {
        message = body;
      } else if (body && typeof body === 'object') {
        const b = body as Record<string, any>;
        code = b.code ?? this.codeForStatus(status);
        message = Array.isArray(b.message) ? b.message.join(', ') : (b.message ?? exception.message);
        detail = b.detail ?? null;
      }
      if (code === 'INTERNAL') code = this.codeForStatus(status);
    } else if (exception instanceof Prisma.PrismaClientInitializationError) {
      // DB 미기동/연결 불가 — 내부 경로·스택 노출 금지
      status = HttpStatus.SERVICE_UNAVAILABLE;
      code = 'DB_UNAVAILABLE';
      message = '데이터베이스에 연결할 수 없습니다';
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        code = 'CONFLICT';
        message = '이미 존재하는 값입니다';
      } else if (exception.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        code = 'NOT_FOUND';
        message = '대상을 찾을 수 없습니다';
      } else {
        status = HttpStatus.BAD_REQUEST;
        code = 'DB_REQUEST';
        message = '요청을 처리할 수 없습니다';
      }
    } else if (exception instanceof Error) {
      message = exception.message;
    }

    // 응답 바디(사용자에게 나가는 것)엔 스택/내부 경로를 절대 안 넣지만, 로그에는 원인 추적을
    // 위해 남긴다. 4xx는 warn(클라이언트 문제일 확률이 높음), 5xx는 error(서버 버그·장애).
    const level = status >= 500 ? 'error' : 'warn';
    const stack = exception instanceof Error && exception.stack ? exception.stack.split('\n').slice(0, 6).join('\n') : undefined;

    logStructured(this.logger, level, 'http_exception', {
      requestId: req?.requestId,
      method: req?.method,
      path: req?.path,
      statusCode: status,
      code,
      message,
      userId: req?.user?.id !== undefined ? req.user.id.toString() : undefined,
      stack,
    });

    res.status(status).json({ error: { code, message, detail } });
  }

  private codeForStatus(status: number): string {
    return (
      {
        [HttpStatus.BAD_REQUEST]: 'VALIDATION',
        [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
        [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
        [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
        [HttpStatus.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
        [HttpStatus.BAD_GATEWAY]: 'TOUR_UPSTREAM',
        [HttpStatus.SERVICE_UNAVAILABLE]: 'QUOTA_EXCEEDED',
      }[status] ?? 'INTERNAL'
    );
  }
}
