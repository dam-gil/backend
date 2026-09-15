import { BadRequestException } from '@nestjs/common';
import { derivePlaceCategoryCode, PlaceCategoryCode } from '../recommend/tag-rules';

/**
 * MAP-BE-004 — 지도 카테고리 7종. 기존 PlaceCategoryCode(8종)에서 ACCOMMODATION 만 뺀 집합이다.
 * 숙박은 지도 탐색 대상이 아니라는 결정(결정 S-1: 숙박은 "예약 결정 영역"이라 코스/탐색 스톱이 아님)의
 * 연장 — 새 분류 체계를 만들지 않고 기존 enum 을 그대로 재사용한다.
 */
export const MAP_CATEGORIES = ['ATTRACTION', 'CULTURE', 'FOOD', 'CAFE', 'ACTIVITY', 'SHOPPING', 'OTHER'] as const;
export type MapCategoryCode = (typeof MAP_CATEGORIES)[number];

const MAP_CATEGORY_SET = new Set<string>(MAP_CATEGORIES);

/** 지도에서 제외되는 카테고리(마커·검색 결과 양쪽에서 동일하게 적용). */
export const MAP_EXCLUDED_CATEGORY: PlaceCategoryCode = 'ACCOMMODATION';

/**
 * 카카오 place_cache 행의 placeType → PlaceCategoryCode.
 *
 * TourAPI 는 contentTypeId 로 8종이 다 나오는데 카카오만 CAFE/FOOD/OTHER 로 눌려 있었다.
 * 그 비대칭이 숙박 제외를 무력화해서(아래 categoryOfCachedPlace 주석 참고) 여기서 대응을 편다.
 * PlaceType 의 나머지('event' 등)는 카카오 매핑에 없어 자연히 OTHER 로 떨어진다.
 */
export const KAKAO_PLACE_TYPE_TO_CATEGORY: Record<string, PlaceCategoryCode> = {
  cafe: 'CAFE', // 기존 동작 그대로
  food: 'FOOD', // 기존 동작 그대로
  lodging: 'ACCOMMODATION', // ★ 이 값이 나와야 지도에서 빠진다
  attraction: 'ATTRACTION',
  culture: 'CULTURE',
  shopping: 'SHOPPING',
  activity: 'ACTIVITY',
};

/**
 * place_cache row → PlaceCategoryCode.
 * place_cache 에는 categoryCode 컬럼이 없고 source/contentTypeId/placeType 만 있어서, 기존
 * derivePlaceCategoryCode() 를 소스별로 그대로 태워 파생한다(매핑표를 새로 만들지 않는다 —
 * 배치 파이프라인과 지도가 서로 다른 규칙으로 갈라지면 같은 장소가 화면마다 다른 카테고리로 보임).
 */
export function categoryOfCachedPlace(row: {
  source?: string | null;
  contentTypeId?: string | null;
  placeType?: string | null;
}): PlaceCategoryCode {
  if (row.source === 'kakao') {
    // 카카오 행은 contentTypeId 가 없고 수집 시점 유형이 placeType 에만 남는다.
    //
    // 예전엔 placeType 을 cafe/food 인지만 보고 나머지를 전부 버렸다(derivePlaceCategoryCode 의
    // kakao 분기가 CAFE/FOOD/OTHER 3종뿐이라서). 그 게이팅 때문에 placeType='lodging' 이어도
    // OTHER 로 떨어져 **숙박이 지도 제외를 우회**했다 — normalizeKakaoPlaceType 을 아무리 넓혀도
    // 여기서 막히므로 같이 푼다.
    return KAKAO_PLACE_TYPE_TO_CATEGORY[row.placeType ?? ''] ?? 'OTHER';
  }
  return derivePlaceCategoryCode({ contenttypeid: row.contentTypeId ?? '' }, 'tour');
}

/** TourAPI 원본 item → PlaceCategoryCode (검색 결과처럼 place_cache 를 안 거친 원본에 사용). */
export function categoryOfTourItem(item: Record<string, any>): PlaceCategoryCode {
  return derivePlaceCategoryCode(item, 'tour');
}

export function isExcludedFromMap(code: PlaceCategoryCode): boolean {
  return code === MAP_EXCLUDED_CATEGORY;
}

/**
 * ?category=ATTRACTION,CULTURE 파싱. 미지정이면 7종 전체.
 * 잘못된 코드와 ACCOMMODATION 은 둘 다 400 — 조용히 무시하면 "왜 숙박이 안 나오지"를 클라이언트가
 * 디버깅할 방법이 없어서, 지도에서 지원하지 않는 카테고리라는 걸 명시적으로 알린다(계약 합의).
 */
export function parseMapCategories(raw?: string | string[]): MapCategoryCode[] {
  if (raw == null || raw === '') return [...MAP_CATEGORIES];

  const tokens = (Array.isArray(raw) ? raw : raw.split(','))
    .flatMap((t) => String(t).split(','))
    .map((t) => t.trim().toUpperCase())
    .filter(Boolean);
  if (!tokens.length) return [...MAP_CATEGORIES];

  const invalid: string[] = [];
  const accommodation: string[] = [];
  for (const t of tokens) {
    if (t === MAP_EXCLUDED_CATEGORY) accommodation.push(t);
    else if (!MAP_CATEGORY_SET.has(t)) invalid.push(t);
  }

  if (accommodation.length) {
    throw new BadRequestException({
      code: 'CATEGORY_NOT_SUPPORTED',
      message: '숙박(ACCOMMODATION)은 지도 탐색 대상이 아닙니다',
      detail: { supported: MAP_CATEGORIES },
    });
  }
  if (invalid.length) {
    throw new BadRequestException({
      code: 'VALIDATION',
      message: `알 수 없는 카테고리: ${invalid.join(', ')}`,
      detail: { supported: MAP_CATEGORIES },
    });
  }

  return [...new Set(tokens)] as MapCategoryCode[];
}
