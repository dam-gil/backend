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
