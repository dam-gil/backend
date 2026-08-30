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
    // 카카오는 수집 시점 lane(cafe/food)이 placeType 에 그대로 남아있다.
    const lane = row.placeType === 'cafe' || row.placeType === 'food' ? row.placeType : undefined;
    return derivePlaceCategoryCode({}, 'kakao', lane);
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
