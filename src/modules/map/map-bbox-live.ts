import { PlaceCache } from '@prisma/client';
import { KakaoPlace } from '../../integrations/kakao-local/kakao-local.service';
import { KAKAO_CATEGORY_GROUP_MAP, normalizeKakaoPlaceType } from '../places/place-type.util';
import { KAKAO_PLACE_TYPE_TO_CATEGORY, MapCategoryCode } from './map-category.util';
import { haversineMeters, normalizeName } from './map-search-merge';

/**
 * MAP-BE-016 — bbox 라이브 카테고리 조회의 순수 로직(카테고리 역매핑 · dedup · 어댑터).
 *
 * 왜 별도 파일인가: map.service 는 이미 크고, 여기 있는 건 전부 **I/O 없는 순수 함수**라
 * 단위 검증이 쉽다. HTTP·DB·캐시는 전부 호출부(MapService)가 한다.
 */

/**
 * bbox 전용 dedup 임계 — **키워드 검색의 500m 와 의도적으로 다르다.**
 *
 * 키워드 검색(map-search-merge.DEDUP_MAX_METERS=500)은 후보가 15×2 라 "같은 이름이 500m 안에
 * 두 개" 가 사실상 같은 장소였다. bbox 는 후보가 수백 개라 사정이 반대다 — 스타벅스·이디야 같은
 * 프랜차이즈가 **한 블록 건너 별개 매장**으로 존재하고, 500m 를 쓰면 그게 하나로 뭉개진다.
 * 그래서 100m 로 좁힌 별도 상수를 둔다.
 *
 * ⚠️ 키워드 쪽 500m 는 실측으로 튜닝된 값이고 map:verify 가 그걸 전제로 돈다 — **건드리지 말 것.**
 */
export const BBOX_DEDUP_MAX_METERS = 100;

/**
 * 지도 카테고리 → 카카오 category_group_code 목록.
 *
 * 손으로 적지 않고 **기존 두 단일 소스에서 파생한다**:
 *   KAKAO_CATEGORY_GROUP_MAP (group code → PlaceType) + KAKAO_PLACE_TYPE_TO_CATEGORY (PlaceType → 지도 카테고리)
 * 역표를 따로 적으면 한쪽만 고쳐졌을 때 조용히 갈린다(public-diary.filter.ts 의 "조건 복사" 사고와 같은 계열).
 *
 * 결과적으로 ACTIVITY·OTHER 는 대응하는 카카오 코드가 없어 **빈 배열** 이고, 그 카테고리만 고른
 * 요청은 라이브 조회를 아예 하지 않는다(호출 낭비 없음). AD5(숙박)는 ACCOMMODATION 으로 떨어지는데
 * 그건 애초에 지도 카테고리(MAP_CATEGORIES) 에 없어서 여기 표에도 안 들어온다.
 */
export const KAKAO_GROUP_CODES_BY_MAP_CATEGORY: Record<string, string[]> = (() => {
  const out: Record<string, string[]> = {};
  for (const [groupCode, placeType] of Object.entries(KAKAO_CATEGORY_GROUP_MAP)) {
    const category = KAKAO_PLACE_TYPE_TO_CATEGORY[placeType];
    if (!category) continue;
    (out[category] ??= []).push(groupCode);
  }
  return out;
})();

/** 요청 카테고리들이 실제로 조회해야 할 카카오 group code 집합(중복 제거). */
export function kakaoGroupCodesFor(categories: MapCategoryCode[]): string[] {
  const set = new Set<string>();
  for (const c of categories) for (const g of KAKAO_GROUP_CODES_BY_MAP_CATEGORY[c] ?? []) set.add(g);
  return [...set];
}

/** dedup·거리 계산에 필요한 최소 형태. place_cache row 와 카카오 문서를 같은 모양으로 맞춘다. */
export interface BboxPoint {
  title: string;
  lat: number;
  lng: number;
}

/**
 * 같은 실물인지 — 키워드 쪽 isSamePlace 와 **판정 규칙은 같고 임계만 다르다**.
 *
 * 지역 접두 제거(stripGeoPrefix)는 쓰지 않는다: 그건 TourAPI 가 "부산 감천문화마을" 처럼 시도명을
 * 붙여 등록하는 걸 떼려는 처리인데, bbox 에서 접두를 떼면 "강남 스타벅스"와 "스타벅스"가 같아져
 * 프랜차이즈 오병합을 오히려 키운다. 정규화 이름 완전일치 + 100m 만 본다.
 */
export function isSamePlaceInBbox(a: BboxPoint, b: BboxPoint, maxMeters = BBOX_DEDUP_MAX_METERS): boolean {
  if (haversineMeters(a, b) > maxMeters) return false;
  return normalizeName(a.title) === normalizeName(b.title);
}

/** place_cache row → dedup 입력. 좌표가 없는 행은 호출부가 이미 걸러 보낸다. */
export function cacheRowToPoint(row: Pick<PlaceCache, 'title' | 'lat' | 'lng'>): BboxPoint {
  return { title: row.title ?? '', lat: row.lat!, lng: row.lng! };
}

/** 카카오 문서 → dedup 입력. x=경도, y=위도(뒤집으면 엉뚱한 곳으로 간다). */
export function kakaoToPoint(k: KakaoPlace): BboxPoint {
  return { title: k.place_name ?? '', lat: Number(k.y), lng: Number(k.x) };
}

/**
 * tap 시 `POST /places/from-kakao` 로 그대로 넘길 수 있는 raw 필드만 추린다(MAP-BE-016 ⑤).
 *
 * 왜 마커에 실어 보내나: 라이브 결과는 place_cache 에 없어서(ephemeral) tap 하면 상세가 503 이다.
 * 프론트가 tap 시점에 upsert 를 한 번 태워야 하는데, 그러려면 카카오 raw 가 필요하다. 서버가 셀
 * 캐시에 raw 를 들고 있다가 꺼내주는 방식보다 **응답에 동봉하는 쪽이 stateless 하고 단순**하다
 * (어차피 카카오에서 이미 받아온 데이터라 추가 조회가 0이다).
 */
export function toKakaoRaw(k: KakaoPlace) {
  return {
    id: k.id,
    place_name: k.place_name,
    category_group_code: k.category_group_code,
    address_name: k.address_name,
    road_address_name: k.road_address_name,
    x: k.x,
    y: k.y,
  };
}

/** 카카오 문서의 지도 카테고리 — group code → placeType → 지도 카테고리(단일 소스 경유). */
export function categoryOfKakaoPlace(k: KakaoPlace): string {
  return KAKAO_PLACE_TYPE_TO_CATEGORY[normalizeKakaoPlaceType(k.category_group_code)] ?? 'OTHER';
}

/**
 * 좌표가 유효한(숫자이고 bbox 안) 카카오 문서만 남긴다.
 * 카카오가 rect 밖을 주는 일은 없지만, 좌표 파싱 실패(NaN)는 방어한다 — NaN 이 섞이면 haversine 이
 * NaN 을 뱉어 dedup 이 전부 "다른 장소"로 통과해 버린다.
 */
export function usableKakaoPlaces(items: KakaoPlace[]): KakaoPlace[] {
  return items.filter((k) => {
    const lat = Number(k.y), lng = Number(k.x);
    return Number.isFinite(lat) && Number.isFinite(lng);
  });
}

/**
 * 셀 캐시 키 — bbox 를 격자로 반올림해 **팬/줌 미세 이동마다 카카오를 다시 때리지 않게** 한다.
 *
 * 소수 3자리(≈110m) 로 반올림한다: 지도를 아주 조금 움직이면 같은 키가 되어 캐시가 맞고, 의미 있게
 * 움직이면 키가 바뀐다. 카테고리 집합도 키에 넣는다(필터가 다르면 결과가 다르므로).
 */
export function bboxCellKey(
  bbox: { swLat: number; swLng: number; neLat: number; neLng: number },
  groupCodes: string[],
): string {
  const r = (n: number) => n.toFixed(3);
  const codes = [...groupCodes].sort().join('+');
  return `map:bbox:live:${r(bbox.swLat)},${r(bbox.swLng)},${r(bbox.neLat)},${r(bbox.neLng)}:${codes}`;
}
