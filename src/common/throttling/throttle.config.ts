/**
 * AI-SRV-013 — 요청 제한 상수. 전부 여기서만 조정(라우트 코드에 숫자 하드코딩 금지).
 * in-memory 저장소(기본 ThrottlerStorageService) — 단일 EC2 인스턴스 전제. 다중화 시
 * ThrottlerModule 의 storage 옵션에 Redis 구현체를 꽂아 교체(가드/데코레이터는 안 바뀜).
 *
 * generateKey 가 컨트롤러+핸들러+tracker 로 키를 만들어서 **엔드포인트마다 독립 카운터** —
 * 예: GET /recommend 의 60/60s 와 GET /courses/mine 의 60/60s 는 서로 안 나눠 씀. 그래서
 * 아래 값들은 "이 서비스 전체가 분당 X번"이 아니라 "이 엔드포인트가 분당 X번"이라 데모(여러
 * 엔드포인트를 오가며 씀)를 막지 않는다.
 */

// 전역 기본 — 장소검색/코스목록/좋아요 등 비용 저렴한 대부분의 엔드포인트.
export const DEFAULT_LIMIT = 60; // 60초당 60회(≈1회/초)
export const DEFAULT_TTL_MS = 60_000;
export const BURST_LIMIT = 5; // 2초당 5회 — 연타·스크립트성 반복 클릭 차단
export const BURST_TTL_MS = 2_000;

// 비용 유발(코스 생성/재생성, 추천) — TourAPI+카카오 여러 콜을 유발하는 엔드포인트만 별도로 더 빡빡하게.
export const EXPENSIVE_LIMIT = 15; // 60초당 15회 — 한 번 계획하면서 몇 차례 다시 생성해봐도 충분
export const EXPENSIVE_TTL_MS = 60_000;
export const EXPENSIVE_BURST_LIMIT = 3; // 2초당 3회
export const EXPENSIVE_BURST_TTL_MS = 2_000;

// 인증(로그인/재발급 등) — 완전 면제는 아니지만 이중클릭·프론트 자동 재발급 재시도에 안 걸리게 burst 만 완화.
export const AUTH_BURST_LIMIT = 10; // 2초당 10회
export const AUTH_BURST_TTL_MS = 2_000;

// MP-BE-019 흡수(P6) — 피드백 등록. 비정상 반복 제출 방지가 목적이라 DEFAULT(60/60s)보다 훨씬 빡빡하게.
export const FEEDBACK_LIMIT = 3; // 60초당 3회
export const FEEDBACK_TTL_MS = 60_000;
