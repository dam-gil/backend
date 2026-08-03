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

/** 카카오는 이 프로젝트가 CE7(카페)/FD6(음식점) 두 그룹만 수집(결정 S-2/S-3) — 호출 시점에 그룹코드를 이미 알고 있어 파싱 불필요. */
export function normalizeKakaoPlaceType(categoryGroupCode: string): PlaceType {
  if (categoryGroupCode === 'CE7') return 'cafe';
  if (categoryGroupCode === 'FD6') return 'food';
  return 'unknown';
}
