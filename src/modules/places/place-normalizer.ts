/**
 * AI-DATA-003 ⑥ — 공통 장소 정규화.
 *
 * 배치 수집(scripts/preprocess-places.ts)과 실시간 조회(place-master.service.ts 를 거치는
 * 검색·추천 후보 경로) 양쪽에서 "TourAPI/카카오 원본 아이템 → place_id 를 붙이기 직전의 공통 형태"로
 * 변환하는 지점을 하나로 모은다. 두 경로가 각자 필드를 뽑아 쓰면 한쪽만 고쳤을 때 형식이 갈라지므로
 * (예: sourceCategory 문자열 조립 방식이 배치·실시간에서 서로 달라지는 식), 반드시 이 두 함수만 거치게 한다.
 *
 * 순수함수 — DB/네트워크 접근 없음. 카테고리명 해석(PlacesService.resolveCategoryPath)처럼 비동기 조회가
 * 필요한 입력은 호출부가 먼저 구해서 opts 로 넘긴다(tag-rules.ts 와 동일한 설계 원칙 — 부수효과 분리).
 */
import {
  derivePlaceCategoryCode,
  derivePlaceSubcategoryCode,
  deriveOptimizationRole,
  PlaceCategoryCode,
  PlaceOptimizationRole,
} from '../recommend/tag-rules';

export type PlaceExternalSource = 'tour' | 'kakao';

export interface NormalizedPlace {
  id: string; // place_id = "{externalSource}:{externalPlaceId}"
  title: string;
  addr1: string | null; // 도로명주소
  jibunAddr: string | null; // AI-DATA-004 ② 지번주소(있으면) — 중복판정 신호
  phone: string | null; // AI-DATA-004 ② 전화번호(있으면) — 중복판정 신호
  lat: number | null;
  lng: number | null;
  regionId: string | null;
  image: string | null;
  categoryCode: PlaceCategoryCode;
  subcategoryCode: string | null;
  optimizationRole: PlaceOptimizationRole;
  externalSource: PlaceExternalSource;
  externalPlaceId: string;
  sourceCategory: string | null; // 외부 API 카테고리명(원문)
  sourceSubcategory: string | null; // 외부 API 카테고리 경로(원문)
  sourceUpdatedAt?: Date;
}

export interface TourNormalizeOptions {
  regionId: string | null;
  /** places.service.ts resolveCategoryPath() 결과 — 없으면 sourceCategory/sourceSubcategory 는 null. */
  categoryPath?: { name: string | null; path: string | null };
  sourceUpdatedAt?: Date;
}

/** ②③④ TourAPI 원본(areaBasedList2/searchKeyword2 등 목록 아이템) → NormalizedPlace. */
export function normalizeTourPlace(item: Record<string, any>, opts: TourNormalizeOptions): NormalizedPlace {
  const categoryCode = derivePlaceCategoryCode(item, 'tour');
  const lat = Number(item.mapy);
  const lng = Number(item.mapx);
  return {
    id: `tour:${item.contentid}`,
    title: item.title,
    addr1: item.addr1 || null,
    jibunAddr: null, // TourAPI 목록 응답엔 지번주소 필드가 없음(상세조회에도 보통 없음) — 항상 null
    phone: item.tel || null,
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    regionId: opts.regionId,
    image: item.firstimage || item.firstimage2 || null,
    categoryCode,
    subcategoryCode: derivePlaceSubcategoryCode(item, 'tour'),
    optimizationRole: deriveOptimizationRole(categoryCode),
    externalSource: 'tour',
    externalPlaceId: String(item.contentid),
    sourceCategory: opts.categoryPath?.name ?? null,
    sourceSubcategory: opts.categoryPath?.path ?? null,
    sourceUpdatedAt: opts.sourceUpdatedAt,
  };
}

export interface KakaoNormalizeOptions {
  regionId: string | null;
  lane: 'cafe' | 'food';
}

/**
 * ③④ 카카오 카테고리 검색(음식점 FD6/카페 CE7) → NormalizedPlace. 두 가지 입력 모양을 다 받는다:
 *  · 카카오 API 원본 문서(id/place_name/x/y/category_group_name/category_name)
 *  · courses.service.ts collectKakaoCandidates() 가 TourAPI 축 규칙 재사용을 위해 이미
 *    contentid/title/mapx/mapy/kakaoCategoryName 꼴로 재구성해둔 아이템(category_group_name 은 없음)
 * 후자만 있는 경우 카테고리 "명"은 경로의 최상위 세그먼트로 근사한다(그룹명 원본 필드가 없어서).
 */
export function normalizeKakaoPlace(item: Record<string, any>, opts: KakaoNormalizeOptions): NormalizedPlace {
  const categoryCode = derivePlaceCategoryCode(item, 'kakao', opts.lane);
  const externalPlaceId = item.id != null ? String(item.id) : String(item.contentid ?? '').replace(/^kakao_/, '');
  const path = String(item.category_name ?? item.kakaoCategoryName ?? '').trim() || null;
  const name = item.category_group_name ? String(item.category_group_name).trim() || null : path?.split('>')[0]?.trim() || null;
  const lat = item.y != null ? Number(item.y) : Number(item.mapy);
  const lng = item.x != null ? Number(item.x) : Number(item.mapx);

  const roadAddr = item.road_address_name || null;
  const jibunAddr = item.address_name || null;

  return {
    id: `kakao:${externalPlaceId}`,
    title: item.place_name ?? item.title,
    addr1: roadAddr || jibunAddr || item.addr1 || null,
    jibunAddr: roadAddr && jibunAddr ? jibunAddr : null, // 도로명이 있어서 addr1 로 안 쓰인 경우만 별도 보관(중복 방지)
    phone: item.phone || null, // 카카오 API 원본 문서에만 있음(courses.service.ts 재구성 아이템엔 없어 보통 null)
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    regionId: opts.regionId,
    image: null, // 카카오 카테고리 검색은 대표이미지를 안 줌
    categoryCode,
    subcategoryCode: derivePlaceSubcategoryCode(item, 'kakao'),
    optimizationRole: deriveOptimizationRole(categoryCode),
    externalSource: 'kakao',
    externalPlaceId,
    sourceCategory: name,
    sourceSubcategory: path,
  };
}
