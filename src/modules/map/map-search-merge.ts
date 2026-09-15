/**
 * 지도 검색 하이브리드 — TourAPI × 카카오 결과 병합. **순수 함수**(외부 호출·DB 없음).
 *
 * 왜 분리했나: 이 로직의 위험은 "못 찾는 것"이 아니라 **엉뚱한 두 장소를 같다고 합치는 것**이다.
 * 합쳐지면 이름·좌표·상세가 한쪽으로 덮여서 지도에 틀린 핀이 생긴다. 규칙을 HTTP 호출과 섞어두면
 * 경계 케이스를 테스트할 수 없으므로 여기로 떼어내고 scripts/verify-map-search-merge.ts 가 고정한다.
 */

/** 같은 실물로 볼 수 있는 좌표 차이의 상한(m). */
export const DEDUP_MAX_METERS = 500;

export type MergeSide = 'tour' | 'kakao';

export type MergeInput = {
  id: string; // TourAPI contentId 또는 카카오 place id
  title: string;
  addr1: string | null;
  lat: number;
  lng: number;
  categoryCode: string;
  /** 카카오가 준 중심좌표까지 거리(m). TourAPI 쪽은 항상 null 이라 서버가 haversine 으로 채운다. */
  distanceMeters: number | null;
};

export type MergedItem = {
  placeId: string;
  title: string;
  addr1: string | null;
  lat: number;
  lng: number;
  categoryCode: string;
  distanceMeters: number | null;
  sources: MergeSide[];
  tourContentId: string | null;
  kakaoPlaceId: string | null;
};

/**
 * 이름 앞에 붙는 지역 접두 — TourAPI 가 "부산 감천문화마을"처럼 시도명을 붙여 등록하는 경우가 있다.
 * 카카오는 안 붙이므로 이걸 떼야 같은 장소로 인식된다(실측: 경포대/감천문화마을).
 */
const GEO_PREFIXES = [
  '서울특별시', '부산광역시', '대구광역시', '인천광역시', '광주광역시', '대전광역시', '울산광역시',
  '세종특별자치시', '강원특별자치도', '전북특별자치도', '제주특별자치도',
  '경기도', '충청북도', '충청남도', '전라남도', '경상북도', '경상남도',
  '서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '강원', '경기', '제주',
  '충북', '충남', '전북', '전남', '경북', '경남',
];

/** 비교용 정규화 — 공백·구두점 제거 + 소문자화(ERICA/erica 처럼 대소문자만 다른 표기 흡수). */
export function normalizeName(name: string): string {
  return (name ?? '').replace(/[^0-9A-Za-z가-힣]/g, '').toLowerCase();
}

function stripGeoPrefix(name: string): string {
  const n = normalizeName(name);
  for (const raw of [...GEO_PREFIXES].sort((a, b) => b.length - a.length)) {
    const p = normalizeName(raw);
    if (n.startsWith(p) && n.length > p.length) return n.slice(p.length);
  }
  return n;
}

/**
 * 같은 실물인가 — **이름 완전일치 AND 좌표 근접**. 둘 다 만족해야 한다.
 *
 * ⚠️ "이름 포함(substring)"이나 자카드 유사도를 쓰면 안 된다(실측): "안목해변" 이 "스타벅스
 * 강릉안목해변점" 의 부분문자열이라 주변 상점이 전부 같은 장소로 합쳐진다. 진짜 중복(강릉 경포대↔
 * 경포대)과 오탐(안목해변↔안목해변주차장)의 자카드가 둘 다 0.50 이라 점수로는 분리도 안 된다.
 *
 * ⚠️ 거리 가드도 필수다 — 이름만 보면 울산의 식당 "경복궁" 과 서울 궁궐 "경복궁"(310km)이 합쳐진다.
 *
 * 임계가 500m 인 이유: 궁궐·캠퍼스처럼 부지가 큰 곳은 두 소스가 정문/경내 등 다른 기준점을 써서
 * 좌표가 벌어진다(실측: 경복궁 176m, 경복궁 별빛야행 400m). 150m 로 조이면 이것들을 놓친다.
 * 도심 10쿼리 466쌍 실측에서 이 규칙이 오탐 0 / 미탐 0 이었다.
 */
export function isSamePlace(a: MergeInput, b: MergeInput): boolean {
  if (haversineMeters(a, b) > DEDUP_MAX_METERS) return false;
  return stripGeoPrefix(a.title) === stripGeoPrefix(b.title) || normalizeName(a.title) === normalizeName(b.title);
}

export function haversineMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/**
 * 두 소스를 합친다. 같은 실물이면 **필드별로 더 나은 쪽**을 쓴다:
 *  · 좌표·거리 = 카카오 (건물 단위라 더 정확하고 distance 를 네이티브로 준다)
 *  · placeId·제목·주소·카테고리 = TourAPI (상세/사진/소개가 붙는 쪽이라 tap 상세가 풍부해진다)
 * 두 id 를 다 운반한다 — 하나만 들면 좌표 정확도(tour만) 또는 상세(kakao만) 중 하나를 잃는다.
 *
 * 정렬은 distanceMeters 오름차순. 거리를 모르는 항목(현위치 미제공)은 뒤로 보내되 원래 순서를 지킨다
 * — 카카오 조회가 정확도순이라 그 순서 자체가 관련성 신호다.
 */
export function mergeSearchResults(tour: MergeInput[], kakao: MergeInput[]): MergedItem[] {
  const usedKakao = new Set<number>();
  const merged: MergedItem[] = [];

  for (const t of tour) {
    const idx = kakao.findIndex((k, i) => !usedKakao.has(i) && isSamePlace(t, k));
    if (idx === -1) {
      merged.push(toItem(t, 'tour'));
      continue;
    }
    usedKakao.add(idx);
    const k = kakao[idx];
    merged.push({
      placeId: t.id, // 상세가 풍부한 쪽을 대표로 — tap 상세는 이걸로 간다
      title: t.title,
      addr1: t.addr1 ?? k.addr1,
      lat: k.lat, // 좌표는 카카오
      lng: k.lng,
      categoryCode: t.categoryCode,
      distanceMeters: k.distanceMeters ?? t.distanceMeters,
      sources: ['tour', 'kakao'],
      tourContentId: t.id,
      kakaoPlaceId: k.id,
    });
  }

  kakao.forEach((k, i) => {
    if (!usedKakao.has(i)) merged.push(toItem(k, 'kakao'));
  });

  return merged
    .map((item, order) => ({ item, order }))
    .sort((a, b) => {
      const da = a.item.distanceMeters;
      const db = b.item.distanceMeters;
      if (da == null && db == null) return a.order - b.order;
      if (da == null) return 1; // 거리 미상은 뒤로
      if (db == null) return -1;
      return da - db || a.order - b.order;
    })
    .map(({ item }) => item);
}

function toItem(src: MergeInput, side: MergeSide): MergedItem {
  return {
    placeId: side === 'kakao' ? `kakao_${src.id}` : src.id,
    title: src.title,
    addr1: src.addr1,
    lat: src.lat,
    lng: src.lng,
    categoryCode: src.categoryCode,
    distanceMeters: src.distanceMeters,
    sources: [side],
    tourContentId: side === 'tour' ? src.id : null,
    kakaoPlaceId: side === 'kakao' ? src.id : null,
  };
}
