/**
 * B9 코스 생성 — 튜닝 대상 상수(결정 N·P). 하드코딩 대신 여기서만 바꾸면 됨.
 */

// 이동수단별 허용 반경(고정 상수 2종, 결정 N) — 장소간/하루 총 이동거리 상한(km)
export const RADIUS_KM = {
  car: { betweenPlaces: 25, perDay: 60 },
  transit: { betweenPlaces: 5, perDay: 15 },
} as const;

export type Transport = keyof typeof RADIUS_KM;

// Stage 0 콜드스타트 판정 — dataScore = UGC기록수·w1 + 저장코스수·w2, 임계 미만이면 콜드스타트
export const COLD_START = {
  wTripCount: 1,
  wCourseCount: 2, // 저장된 코스 1건이 여행기록 1건보다 그 지역에 대한 신호로서 더 강하다고 가정
  threshold: 5,
};

// Stage 0 지역 유사도 — 코사인 결과가 이 값 미만이면 "유사 지역 없음"으로 취급(억지로 끼워맞추지 않음)
export const REGION_SIMILARITY_MIN = 0.6;

// ── AI-SRV-004 최적화 엔진 실행 환경 ──────────────────────────────────
// 실행시간 bound 는 1차로 입력 상한(CreateCourseDto: days 1~5, mustInclude ≤10, liked ≤5 — 이미 있던
// 값)이 담당 — course-assembly.ts 의 pickDiverse() 가 이 상한으로 이미 routeOrder()/2-opt 에 들어갈
// 집합을 최대 days*PLACES_PER_DAY(=25)개로 선별해두기 때문에, O(n³)인 2-opt 도 25개 기준 ~15,600회
// 비교(수 ms)로 안전함. 아래 예산은 그 위에 얹는 안전망 — 나중에 캡을 올려도 2-opt 가 무한정 안
// 돌고 그 시점까지의 최선(best-so-far)을 반환하게 강제(course-router.ts twoOptOnce).
export const TWO_OPT_TIME_BUDGET_MS = 500;

// AI-SRV-004 — 이 코스를 만든 알고리즘 버전 기본값. 배포 시 .env 의 ALGO_VERSION 으로 오버라이드
// 가능(재배포 없이 값만 바꿔서 A/B·디버깅·재현에 씀) — courses.service.ts 가 실제로 읽는 지점.
export const DEFAULT_ALGO_VERSION = 'v1-nn-2opt';
