/**
 * COM-DATA-004 — 원시 장소유형 정규화(TourAPI contentTypeId / 카카오 category_group_code → 공통 값).
 * 취향 카테고리(자연/역사문화/액티비티/힐링, tag-rules.ts)와는 완전히 별개 — 이건 "이 장소가 관광지냐
 * 식당이냐" 같은 원시 유형이고, 취향 분류는 그 위에 얹는 별도 축(이번엔 손 안 댐).
 */
export type PlaceType = 'attraction' | 'culture' | 'event' | 'activity' | 'lodging' | 'shopping' | 'food' | 'cafe' | 'unknown';

const TOUR_CONTENT_TYPE_MAP: Record<string, PlaceType> = {
  '12': 'attraction', // 관광지
  '14': 'culture', // 문화시설
  '15': 'event', // 축제공연행사
  '25': 'attraction', // 여행코스 — 별도 유형을 새로 만들 만큼 비중이 없어 관광지로 편입
  '28': 'activity', // 레포츠
  '32': 'lodging', // 숙박(결정 S-1: 추천 대상 아니지만 캐시 자체는 원시유형 그대로 기록)
  '38': 'shopping', // 쇼핑
  '39': 'food', // 음식점(TourAPI 원시유형은 카페 구분 없음 — 결정 S-3: 얕은 데이터라 AI 경로에서 어차피 제외)
};

export function normalizeTourPlaceType(contentTypeId: string | null | undefined): PlaceType {
  if (!contentTypeId) return 'unknown';
  return TOUR_CONTENT_TYPE_MAP[contentTypeId] ?? 'unknown';
}

/**
 * 카카오 category_group_code → PlaceType.
 *
 * 원래는 CE7/FD6 만 있었다(결정 S-2/S-3 — 코스용 카페·음식점만 수집하던 시절). 키워드 검색으로
 * 아무 장소나 들어올 수 있게 되면서 **AD5(숙박)** 가 문제가 된다: 매핑이 없으면 'unknown' →
 * 카테고리 OTHER 로 파생돼, "숙박은 지도 탐색 대상이 아니다"(결정 S-1)를 우회해 지도에 뜬다.
 *
 * 여기 없는 코드(주차장 PK6, 중개업소 AG2, 은행 BK9, 병원 HP8 …)는 의도적으로 'unknown' 이다 —
 * 지도에 OTHER 로 노출되는 게 맞는지는 별개 판단이라 이번 범위에 넣지 않았다.
 */
/**
 * ⚠️ export 인 이유: 지도 bbox 라이브 조회(MAP-BE-016)가 **역방향**(지도 카테고리 → 카카오 group code)
 * 매핑을 이 표에서 파생한다. 역매핑을 손으로 또 적으면 한쪽만 고쳐졌을 때 조용히 갈린다
 * (public-diary.filter.ts 가 겪은 "조건 복사" 사고와 같은 계열) — 단일 소스를 유지한다.
 */
export const KAKAO_CATEGORY_GROUP_MAP: Record<string, PlaceType> = {
  CE7: 'cafe', // 카페
  FD6: 'food', // 음식점
  AD5: 'lodging', // 숙박 — 지도에서 제외되는 유일한 유형
  AT4: 'attraction', // 관광명소
  CT1: 'culture', // 문화시설
  MT1: 'shopping', // 대형마트
  CS2: 'shopping', // 편의점
};

export function normalizeKakaoPlaceType(categoryGroupCode: string | null | undefined): PlaceType {
  if (!categoryGroupCode) return 'unknown';
  return KAKAO_CATEGORY_GROUP_MAP[categoryGroupCode] ?? 'unknown';
}
