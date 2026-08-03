import { ApiProperty } from '@nestjs/swagger';

/** AllExceptionsFilter 가 모든 에러에 공통으로 씌우는 포맷 — Swagger 응답 예시용(04_BACKEND_DESIGN §7). */
export class ErrorBodyDto {
  @ApiProperty({ example: 'VALIDATION', description: '기계가 분기하기 위한 코드(예: VALIDATION, UNAUTHORIZED, NOT_FOUND, RATE_LIMITED, TOUR_UPSTREAM)' })
  code!: string;

  @ApiProperty({ example: '잘못된 요청입니다', description: '사람이 읽는 메시지(한국어)' })
  message!: string;

  @ApiProperty({ example: null, nullable: true, description: '부가 정보(예: 429 의 retryAfterSec) — 없으면 null' })
  detail!: unknown;
}

export class ErrorResponseDto {
  @ApiProperty({ type: ErrorBodyDto })
  error!: ErrorBodyDto;
}
