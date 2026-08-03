import { LogLevel } from '@nestjs/common';

/**
 * AI-SRV-001 — 환경 프로파일. 소규모 팀이라 "개발"은 local 로 흡수(로컬 PGlite/s3rver).
 * staging 은 상시 서버가 아니라 "배포 가능한 프로파일"(별도 DB/.env, 필요할 때만 뜸) — AI-SRV-017
 * (CI/CD 배포 단계 분리)에서 이 프로파일을 배포 타깃으로 그대로 재사용한다.
 *
 * NODE_ENV 와 별개 변수인 이유: Dockerfile 이 이미지 레벨에서 NODE_ENV=production 을 고정해두는데,
 * 이건 Express/각종 라이브러리가 프로덕션 최적화 모드로 동작하게 하려는 목적이라 staging 배포도
 * 똑같이 그 상태이길 원함(운영과 동일 성능 특성으로 검증). 반면 APP_ENV 는 "어느 DB/키/가드/로그레벨을
 * 쓸지" 우리 자체 로직 전용 신호라 staging 과 production 을 구분해야 해서 NODE_ENV 를 재활용하지 않음.
 */
const APP_ENVS = ['local', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

/** 알 수 없거나 미설정이면 안전하게 'local' 로 취급(운영으로 오판해 실수로 가드를 우회하지 않게, 반대로
 * 운영으로 잘못 취급해 가드가 로컬 작업을 막는 것도 없게 — 이쪽이 더 안전한 기본값). */
export function resolveAppEnv(): AppEnv {
  const raw = process.env.APP_ENV;
  return (APP_ENVS as readonly string[]).includes(raw ?? '') ? (raw as AppEnv) : 'local';
}

export function isProduction(): boolean {
  return resolveAppEnv() === 'production';
}

/** 환경별 로그 수준(AI-SRV-001 ④) — production 은 노이즈·로그 비용 줄이게 debug 제외,
 * local/staging 은 디버깅 편의 우선. */
export function logLevelsFor(appEnv: AppEnv): LogLevel[] {
  return appEnv === 'production' ? ['error', 'warn', 'log'] : ['error', 'warn', 'log', 'debug'];
}
