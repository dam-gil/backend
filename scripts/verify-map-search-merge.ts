/**
 * 지도 검색 병합 규칙 검증 — 순수 함수라 DB·서버 없이 돈다.
 *
 * 케이스는 **운영 두 API 에서 실제로 나온 쌍**(서울·부산 10쿼리 466쌍 실측)과, 오검출이 날 수 있는
 * 경계로 골랐다. 여기가 깨지면 지도에 엉뚱한 핀이 생기거나(오탐) 같은 장소가 두 번 뜬다(미탐).
 *
 * 사용법: npm run map-search:verify
 */
import { isSamePlace, mergeSearchResults, type MergeInput } from '../src/modules/map/map-search-merge';

const P = (title: string, lat: number, lng: number, extra: Partial<MergeInput> = {}): MergeInput => ({
  id: extra.id ?? title,
  title,
  addr1: extra.addr1 ?? null,
  lat,
  lng,
  categoryCode: extra.categoryCode ?? 'ATTRACTION',
  distanceMeters: extra.distanceMeters ?? null,
});

type Case = { label: string; a: MergeInput; b: MergeInput; same: boolean };

const CASES: Case[] = [
  // ── 진짜 중복(실측 12쌍에서 발췌) ──────────────────────────────────
  { label: '광안리해수욕장 0.0m', same: true,
    a: P('광안리해수욕장', 35.153087, 129.118666), b: P('광안리해수욕장', 35.153087, 129.118666) },
  { label: '띄어쓰기만 다름 1.0m', same: true,
    a: P('감천문화마을기념품숍', 35.097389, 129.010742), b: P('감천문화마을 기념품숍', 35.097398, 129.010745) },
  { label: '지역접두 제거 6.7m', same: true,
    a: P('부산 감천문화마을', 35.097461, 129.010563), b: P('감천문화마을', 35.097521, 129.010563) },
  { label: '경복궁 176.7m (정문↔경내)', same: true,
    a: P('경복궁', 37.579617, 126.977041), b: P('경복궁', 37.578611, 126.976897) },
  { label: '경복궁 별빛야행 399.8m', same: true,
    a: P('경복궁 별빛야행', 37.579617, 126.977041), b: P('경복궁 별빛야행', 37.576100, 126.976500) },
  { label: '대소문자만 다름(ERICA/erica)', same: true,
    a: P('한양대학교 ERICA 캠퍼스', 37.301930, 126.842705), b: P('한양대학교 erica캠퍼스', 37.301930, 126.842705) },

  // ── 오탐 방어: 이름이 겹치지만 다른 실물 ────────────────────────────
  { label: '★ 울산 경복궁(식당) vs 서울 경복궁 310km', same: false,
    a: P('경복궁', 35.538800, 129.331100), b: P('경복궁', 37.579617, 126.977041) },
  { label: '부분문자열 오탐(안목해변 ⊂ 스타벅스 강릉안목해변점)', same: false,
    a: P('안목해변', 37.772262, 128.948275), b: P('스타벅스 강릉안목해변점', 37.771312, 128.948832) },
  { label: '안목해변 vs 안목해변주차장 230m', same: false,
    a: P('안목해변', 37.772262, 128.948275), b: P('안목해변주차장', 37.774300, 128.948100) },
  { label: '부산타워 vs 부산타워 기프트샵 2.3m', same: false,
    a: P('부산타워', 35.100500, 129.032200), b: P('부산타워 기프트샵', 35.100520, 129.032210) },
  { label: '감천문화마을 vs 감천문화마을안내센터', same: false,
    a: P('감천문화마을', 35.097521, 129.010563), b: P('감천문화마을안내센터', 35.097550, 129.010530) },
  { label: '경복궁 vs 경복궁식당 (300m 내)', same: false,
    a: P('경복궁', 37.579617, 126.977041), b: P('경복궁식당', 37.577800, 126.975900) },
  { label: '한양대 캠퍼스 vs 융합교육관 788m (입도 불일치)', same: false,
    a: P('한양대학교 erica 캠퍼스', 37.301930, 126.842705), b: P('한양대학교 ERICA캠퍼스 융합교육관', 37.295704, 126.838442) },
];

let failed = 0;
console.log('── isSamePlace (이름 완전일치 AND 좌표 ≤500m) ──');
for (const c of CASES) {
  const got = isSamePlace(c.a, c.b);
  const ok = got === c.same;
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'OK' : '!!'} ${c.label.padEnd(44)} → ${String(got).padEnd(5)} (기대 ${c.same})`);
}

console.log('\n── mergeSearchResults ──');
const tour: MergeInput[] = [
  P('광안리해수욕장', 35.153087, 129.118666, { id: '264570', distanceMeters: 5000 }),
  P('경복궁', 37.579617, 126.977041, { id: '264337', distanceMeters: 300 }),
];
const kakao: MergeInput[] = [
  P('광안리해수욕장', 35.153100, 129.118700, { id: '8171706', distanceMeters: 4900 }),
  P('광안리 카페', 35.154000, 129.119000, { id: '999', categoryCode: 'CAFE', distanceMeters: 100 }),
];
const merged = mergeSearchResults(tour, kakao);
for (const m of merged) {
  console.log(`  ${String(m.distanceMeters).padStart(5)}m  placeId=${m.placeId.padEnd(10)} ` +
    `sources=[${m.sources.join(',')}]`.padEnd(22) +
    `tour=${String(m.tourContentId).padEnd(8)} kakao=${String(m.kakaoPlaceId).padEnd(9)} ${m.title}`);
}
const checks: [string, boolean][] = [
  ['중복 1건으로 병합(3건 입력 → 3건 출력이 아니라 3건)', merged.length === 3],
  ['광안리해수욕장이 1건만 존재', merged.filter((m) => m.title === '광안리해수욕장').length === 1],
  ['병합 항목의 sources 가 [tour,kakao]', merged.find((m) => m.title === '광안리해수욕장')!.sources.join() === 'tour,kakao'],
  ['병합 항목 placeId = TourAPI id', merged.find((m) => m.title === '광안리해수욕장')!.placeId === '264570'],
  ['병합 항목 좌표 = 카카오', merged.find((m) => m.title === '광안리해수욕장')!.lat === 35.153100],
  ['병합 항목 거리 = 카카오', merged.find((m) => m.title === '광안리해수욕장')!.distanceMeters === 4900],
  ['카카오 단독은 kakao_ 접두', merged.find((m) => m.title === '광안리 카페')!.placeId === 'kakao_999'],
  ['distanceMeters 오름차순 정렬', merged.map((m) => m.distanceMeters!).every((d, i, a) => i === 0 || a[i - 1] <= d)],
];
for (const [label, ok] of checks) {
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'OK' : '!!'} ${label}`);
}

console.log('\n── 한쪽 소스가 빈 경우 ──');
const onlyTour = mergeSearchResults(tour, []);
const onlyKakao = mergeSearchResults([], kakao);
for (const [label, ok] of [
  ['TourAPI 만: 2건, sources=[tour]', onlyTour.length === 2 && onlyTour.every((m) => m.sources.join() === 'tour')],
  ['카카오만: 2건, sources=[kakao]', onlyKakao.length === 2 && onlyKakao.every((m) => m.sources.join() === 'kakao')],
  ['양쪽 다 빔: 0건', mergeSearchResults([], []).length === 0],
] as [string, boolean][]) {
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'OK' : '!!'} ${label}`);
}

const total = CASES.length + checks.length + 3;
console.log(`\n[map-search:verify] cases=${total} passed=${total - failed} failed=${failed}`);
if (failed) process.exitCode = 1;
