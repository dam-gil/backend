import { Logger } from '@nestjs/common';

/**
 * 요청 로깅 미들웨어 / 외부 API 클라이언트 / 에러 필터가 공유하는 최소 구조화 로그 헬퍼.
 * COM-SRV-005(로깅/관측) — winston/pino 같은 별도 라이브러리 없이 NestJS 기본 Logger를
 * 그대로 쓰고, 메시지 바디만 한 줄 JSON으로 남겨서 나중에 파싱/수집(CloudWatch 등,
 * 이번 범위 밖 후속 과제)이 쉽게 한다.
 */
export type LogLevel = 'log' | 'warn' | 'error' | 'debug';

export function logStructured(logger: Logger, level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  logger[level](JSON.stringify({ event, ts: new Date().toISOString(), ...fields }));
}

// 필드명이 이 패턴에 해당하면 값을 무조건 마스킹(키/토큰/시크릿/비밀번호/인증헤더류).
// 이름 기반 매칭이라 새로운 민감필드가 생겨도 이름에 이 단어들이 들어가면 자동으로 잡힘.
const SENSITIVE_KEY_PATTERN = /token|secret|password|passwd|api[_-]?key|service[_-]?key|authorization|cookie|^key$/i;

// AI-SRV-014 위치정보 로그 미기록 — 좌표 키는 부분일치(substring)로 잡으면 x/y처럼 짧은 이름이
// max/day 같은 무관한 키에 오탐하므로, 전체 키 이름이 정확히 일치할 때만 좌표로 취급한다.
const COORDINATE_KEY_NAMES = new Set(['lat', 'lng', 'latitude', 'longitude', 'x', 'y', 'mapx', 'mapy']);

// 소수점 2자리 절삭 ≈ 반경 1.1km(시/구 단위) — "이 지역 호출이 실패"는 여전히 추적 가능하되
// 개인 식별(정확한 위치)은 불가능한 수준. 실제 API 호출에 쓰는 원본 정밀도는 건드리지 않고,
// 로그에 넣을 값만 이 함수를 거친 사본으로 별도 계산한다.
const COORDINATE_LOG_PRECISION = 2;

function truncateCoordinateForLog(value: unknown): unknown {
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isNaN(num) ? value : Number(num.toFixed(COORDINATE_LOG_PRECISION));
}

/**
 * 외부 API 호출 파라미터 등 key-value 객체를 로그에 남기기 전 처리(구조는 유지):
 * - 민감키(토큰/시크릿/비밀번호 등) → 완전 마스킹
 * - 좌표키(lat/lng/x/y/mapX/mapY 등) → 소수점 2자리로 절삭한 사본(원본 파라미터는 무변경)
 */
export function maskSensitiveParams(params: Record<string, unknown>): Record<string, unknown> {
  const masked: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      masked[k] = '***';
    } else if (COORDINATE_KEY_NAMES.has(k.toLowerCase())) {
      masked[k] = truncateCoordinateForLog(v);
    } else {
      masked[k] = v;
    }
  }
  return masked;
}

/**
 * 외부 API 에러 응답 본문 등 원문 텍스트를 로그에 남길 때 쓰는 요약 함수 — URL 쿼리스트링에
 * 섞여 있을 수 있는 serviceKey/api_key/token 등을 마스킹하고, 길이도 제한한다(원문 그대로
 * 로그에 남기지 않음).
 */
export function summarizeErrorDetail(text: string, maxLen = 300): string {
  const masked = text
    .replace(/(serviceKey|service[_-]?key|api[_-]?key|token|secret)=[^&\s"']+/gi, '$1=***')
    .replace(/\b(lat|lng|latitude|longitude|mapX|mapY|x|y)=[^&\s"']+/gi, '$1=***');
  return masked.length > maxLen ? masked.slice(0, maxLen) + '…' : masked;
}
