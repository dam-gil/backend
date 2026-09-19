/**
 * 주소 문자열 → canonical `Region`(sgg) 파생 — **순수 함수 모듈**(I/O 없음, 외부 의존성 0).
 *
 * 원래 축제 regionId 백필(#52)을 위해 `scripts/lib/festival-address-region.ts` 로 만들었는데,
 * 다이어리 지역 태깅(trip_regions)도 **같은 변환**이 필요해져 `src/` 로 승격했다 — scripts 는
 * 앱에서 import 할 수 없기 때문이다. 로직은 한 줄도 바뀌지 않았고, 고정 표본 검증
 * (`scripts/verify-festival-address-region.ts`)도 그대로 이 파일을 가리킨다.
 *
 * 왜 좌표가 아니라 주소인가: 좌표 → 행정구역은 외부 API(카카오 coord2regioncode) 호출이 필요해
 * 쿼터·장애에 묶이는데, 주소는 이미 우리 DB(place_cache.addr1 / festivals.address)에 있다.
 * 대신 주소 표기가 제각각이라 별칭·통합시(세종 등) 처리가 필요하고, 그게 아래 상수들이다.
 *
 * ⚠️ 매칭 실패는 **null 로 남긴다**(추측하지 않는다) — "엉뚱한 지역이 나오는" 게 빈 값보다 나쁘다.
 */

/** canonical `Region.name`(level=sido) 은 광역시가 축약형('서울')이라 주소 표기와 다르다. */
export const SIDO_ALIAS: Record<string, string> = {
  // ── 운영 264건에서 실제로 관측된 표기 ──────────────────────────────
  서울특별시: '서울',
  서울특별: '서울', // 절단된 주소 1건 실존
  인천광역시: '인천',
  인천: '인천',
  부산광역시: '부산',
  부산: '부산',
  대전광역시: '대전',
  대구광역시: '대구',
  울산광역시: '울산',
  강원: '강원특별자치도',
  충남: '충청남도',
  // ── 미관측이지만 같은 계열이라 미리 받아둔다(TourAPI 표기가 언제든 섞여 들어온다) ──
  광주광역시: '광주',
  대전: '대전',
  대구: '대구',
  울산: '울산',
  광주: '광주',
  강원도: '강원특별자치도',
  충북: '충청북도',
  경남: '경상남도',
  경북: '경상북도',
  전남: '전라남도',
  전북: '전북특별자치도',
  경기: '경기도',
  제주: '제주특별자치도',
  제주도: '제주특별자치도',
  세종: '세종특별자치시',
};

/**
 * 행정구역 개편으로 **주소에만 있고 regions 마스터에는 없는** 통합 광역단체.
 * 시군구명은 개편 전 그대로라, 후보 상위 시도를 **여기 적힌 것만으로 한정**해서 매칭한다
 * (전국에서 이름으로 찾으면 '광주시'(경기도)·'동구'(대전/부산/…) 같은 동명이 섞인다).
 */
export const MERGED_SIDO_PARENTS: Record<string, readonly string[]> = {
  전남광주통합특별시: ['광주', '전라남도'],
};

export type RegionRow = {
  id: string;
  level: string;
  name: string;
  parentId: string | null;
};

export type RegionIndex = {
  sidoIdByName: Map<string, string>;
  /** `${parentId}|${sggName}` → sgg id 목록(동명이 있으면 2개 이상). */
  sggIdsByParentAndName: Map<string, string[]>;
  /** 시군구가 없는 광역단체(자식 sgg 가 자기 이름 하나뿐) → 그 sgg id. 현재 세종 하나. */
  selfNamedSggByParentId: Map<string, string>;
};

const key = (parentId: string, name: string) => `${parentId}|${name}`;

export function buildRegionIndex(rows: readonly RegionRow[]): RegionIndex {
  const sidoIdByName = new Map<string, string>();
  const sggIdsByParentAndName = new Map<string, string[]>();
  const sggByParent = new Map<string, RegionRow[]>();

  for (const row of rows) {
    if (row.level === 'sido') {
      sidoIdByName.set(row.name, row.id);
    } else if (row.level === 'sgg' && row.parentId) {
      const k = key(row.parentId, row.name);
      sggIdsByParentAndName.set(k, [...(sggIdsByParentAndName.get(k) ?? []), row.id]);
      sggByParent.set(row.parentId, [...(sggByParent.get(row.parentId) ?? []), row]);
    }
  }

  // 시도 이름이 필요하므로 sido 를 다 모은 뒤에 한 번 더 돈다.
  const sidoNameById = new Map([...sidoIdByName].map(([name, id]) => [id, name]));
  const selfNamedSggByParentId = new Map<string, string>();
  for (const [parentId, children] of sggByParent) {
    // "자식이 딱 하나 + 그 이름이 상위 시도와 동일" 만 인정한다. 세종처럼 시군구 자체가 없는
    // 광역단체의 형태다. 서울(25개)·부산(16개)처럼 실제 시군구가 있는 곳은 절대 걸리지 않는다.
    if (children.length !== 1) continue;
    const only = children[0];
    if (only.name !== sidoNameById.get(parentId)) continue;
    selfNamedSggByParentId.set(parentId, only.id);
  }

  return { sidoIdByName, sggIdsByParentAndName, selfNamedSggByParentId };
}

export type MatchVia = 'sgg' | 'merged-sgg' | 'self-named-sgg';
export type MatchFailure = 'no-address' | 'unknown-sido' | 'unknown-sgg' | 'ambiguous-sgg';

export type MatchResult =
  | { matched: true; regionId: string; via: MatchVia }
  | { matched: false; reason: MatchFailure; sidoToken: string | null; sggToken: string | null };

/**
 * 주소 앞 두 토큰(시도, 시군구)으로 canonical sgg region 을 찾는다.
 *
 * 항상 **시도를 먼저 확정하고 그 아래에서만** 시군구를 찾는다 — 동명 시군구(고성군: 강원·경남,
 * 중구/남구: 여러 광역시)가 섞이지 않게 하는 핵심 제약이다.
 */
export function matchFestivalRegion(
  address: string | null | undefined,
  index: RegionIndex,
): MatchResult {
  const tokens = (address ?? '').trim().split(/\s+/).filter(Boolean);
  const sidoToken = tokens[0] ?? null;
  const sggToken = tokens[1] ?? null;

  if (!sidoToken) {
    return { matched: false, reason: 'no-address', sidoToken: null, sggToken: null };
  }

  const mergedParents = MERGED_SIDO_PARENTS[sidoToken];
  const parentIds = mergedParents
    ? mergedParents.map((n) => index.sidoIdByName.get(n)).filter((id): id is string => !!id)
    : [index.sidoIdByName.get(SIDO_ALIAS[sidoToken] ?? sidoToken)].filter(
        (id): id is string => !!id,
      );

  if (parentIds.length === 0) {
    return { matched: false, reason: 'unknown-sido', sidoToken, sggToken };
  }

  if (sggToken) {
    const candidates = parentIds.flatMap(
      (parentId) => index.sggIdsByParentAndName.get(key(parentId, sggToken)) ?? [],
    );
    // 후보가 2개 이상이면 **고르지 않는다**. 틀릴 바엔 null 이 낫다.
    if (candidates.length > 1) {
      return { matched: false, reason: 'ambiguous-sgg', sidoToken, sggToken };
    }
    if (candidates.length === 1) {
      return { matched: true, regionId: candidates[0], via: mergedParents ? 'merged-sgg' : 'sgg' };
    }
  }

  // 시군구가 없는 광역단체(세종) — 주소의 2번째 토큰이 도로명이라 위에서 안 맞는다.
  // 통합 시도(전남광주)는 상위 후보가 2개라 이 폴백을 쓰지 않는다(어느 쪽인지 정할 근거가 없다).
  if (!mergedParents) {
    const selfNamed = index.selfNamedSggByParentId.get(parentIds[0]);
    if (selfNamed) return { matched: true, regionId: selfNamed, via: 'self-named-sgg' };
  }

  return { matched: false, reason: 'unknown-sgg', sidoToken, sggToken };
}

/**
 * `matchFestivalRegion` 의 도메인 중립 별칭 — 다이어리·장소 등 축제가 아닌 호출부가 쓴다.
 * 원래 이름은 #52 축제 스크립트가 쓰고 있어 그대로 남긴다(무회귀).
 */
export const matchAddressRegion = matchFestivalRegion;
