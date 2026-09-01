import { ApiProperty } from '@nestjs/swagger';

/** 헬스 응답 — **문서 전용**(런타임 미사용). 실제 반환값 그대로 기술(2026-09-01 실측). */
export class HealthChecksDto {
  @ApiProperty({ example: 'up', description: 'up | down — Prisma ping' }) db!: string;
  @ApiProperty({ example: 'up', description: 'up | down — Redis ping' }) redis!: string;
  @ApiProperty({ example: 'set', description: 'set | missing — TOUR_API_KEY 설정 여부' }) tourApiKey!: string;
}

export class ExternalApiStatDto {
  @ApiProperty({ example: 'tour', description: 'tour | kakao' }) service!: string;
  @ApiProperty({ example: '20260901', description: '집계 기준일(YYYYMMDD)' }) date!: string;
  @ApiProperty({ example: 175, description: '당일 누적 호출 수' }) callCount!: number;
  @ApiProperty({ example: 102, description: '당일 누적 실패 수' }) errorCount!: number;
  @ApiProperty({ example: 0.583, description: 'errorCount / callCount' }) errorRate!: number;
}

export class HealthResponseDto {
  @ApiProperty({ example: 'ok', description: 'ok | degraded — db·redis 가 모두 up 이어야 ok' }) status!: string;
  @ApiProperty({ example: 'local', description: 'local | dev | prod' }) appEnv!: string;
  @ApiProperty({ example: 1, description: '프로세스 기동 후 경과(초)' }) uptimeSec!: number;
  @ApiProperty({ type: HealthChecksDto }) checks!: HealthChecksDto;
  @ApiProperty({ type: [ExternalApiStatDto], description: '외부 API 당일 호출 통계(쿼터 소진 추적용)' })
  externalApis!: ExternalApiStatDto[];
}
