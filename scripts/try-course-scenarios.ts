/**
 * B9 전체 파이프라인(Stage 0~5) 다중 시나리오 QA 배치.
 * data/course-scenarios.json 을 읽어 각 시나리오를 실 TourAPI+카카오 Local+실 DB(PGlite) 로 돌리고
 * outputs/results/course_scenarios.json 에 결과를 남긴다.
 *
 * 코드를 고치지 않고 시나리오만 늘리려면: data/course-scenarios.json 의
 * scenarios 배열에 항목을 추가하고 다시 실행하면 됨.
 *
 * 이 스크립트가 조립하는 course 는 try-course-full.ts 와 동일하게 assembleCourse()(Stage4/5)까지
 * 실제로 실행한다 — 과거엔 Stage2+3(분류+점수화) 랭킹만 찍었으나, 검수자가 코드를 안 돌리고도
 * car/transit 반경 차이·다일차 분할·필수장소 앵커·카카오 카페·맛집 레인을 결과 JSON만으로 채점할 수
 * 있어야 해서 확장함(2026-07-29). 점수·배제·라우팅 로직 자체는 손대지 않고, 이미 courses.service.ts/
 * try-course-full.ts 가 쓰는 순수함수(assembleCourse 등)를 그대로 재사용한다.
 *
 * DB(dev-db.mjs)가 떠 있어야 Stage0 콜드스타트 판정이 된다 — 검수자는 이 스크립트를 직접 돌릴 필요
 * 없이 커밋된 outputs/results/course_scenarios.json 만 읽으면 된다.
 *
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함):
 *   npm run course:scenarios
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('course:scenarios');
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';
import { classifyPlace, deriveAxesFromCategory, isExcludedCandidate, seasonOf, Category, Mood } from '../src/modules/recommend/tag-rules';
import { CourseCandidate, CourseScoreResult, laneOf, scoreCourseCandidate, targetMoodVector } from '../src/modules/recommend/course-score';
import { ScoredCandidate, assembleCourse } from '../src/modules/recommend/course-assembly';
import { computeCategoryDist, dataScore, findSimilarRegion, isColdStart } from '../src/modules/recommend/region-similarity';
import { DEFAULT_ALGO_VERSION, Transport } from '../src/modules/recommend/course.config';

const KEY = process.env.TOUR_API_KEY!;
const BASE = 'https://apis.data.go.kr/B551011/KorService2';
const KAKAO_KEY = process.env.KAKAO_REST_KEY ?? '';
// 별도 PrismaClient 로 PGlite 공유 연결에 붙을 때 prepared-statement 오염 방지(try-course-full.ts 와 동일 트릭)
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}&pgbouncer=true` });

const DATA_PATH = join(__dirname, '../data/course-scenarios.json');
const OUTPUT_PATH = join(__dirname, '../outputs/results/course_scenarios.json');

const KEYWORD_PLACE_TYPES = new Set(['12', '14', '28', '38']); // liked/mustInclude/start 키워드 매칭 허용 유형(TourAPI)
const KEYWORD_TYPE_FIT: Record<string, number> = { '12': 20, '14': 15, '28': 10, '38': -10 }; // courses.service.ts 와 동일(QA 버그1)
const REFERENCE_AREAS = [1, 6, 39]; // 콜드스타트 비교용 참고 지역(서울·부산·제주) — 전국 사전계산 배치는 범위 아님

interface Scenario {
  id: string;
  label: string;
  area: number;
  theme: string[];
  mood: Mood[];
  category: Category[];
  liked?: string;
  mustInclude?: string[]; // 필수 방문 장소 키워드(결정 K: 점수 무관 앵커)
  start?: string; // 시작 장소 키워드(있으면 동선의 첫 앵커)
  transport?: Transport; // 기본 car
  days?: number; // 기본 1
  types?: string[];
  rows?: number;
}

interface LikedChange {
  id: string;
  label: string;
  basedOn: string;
  liked: string;
}

async function call(op: string, params: Record<string, string | number | undefined>) {
  if (!KEY) throw new Error('.env 에 TOUR_API_KEY 가 없음');
  const qs = new URLSearchParams({ serviceKey: KEY, MobileOS: 'ETC', MobileApp: 'Triplog', _type: 'json' });
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') qs.set(k, String(v));
  const res = await fetch(`${BASE}/${op}?${qs.toString()}`, { signal: AbortSignal.timeout(20000) });
  const json = JSON.parse(await res.text());
  const body = json?.response?.body;
  return { totalCount: body?.totalCount ?? 0, items: (body?.items?.item ?? []) as Record<string, any>[] };
}

/** 카카오 Local 카테고리 검색 저수준 호출 — KakaoLocalService.searchByCategory 와 동일 계약(결정 S-2/S-3). */
async function kakaoCall(categoryGroupCode: string, x: string, y: string, radius: number, size = 15): Promise<Record<string, any>[]> {
  if (!KAKAO_KEY) return [];
  const qs = new URLSearchParams({
    category_group_code: categoryGroupCode,
    x,
    y,
    radius: String(Math.min(radius, 20000)),
    size: String(Math.min(size, 15)),
    sort: 'distance',
  });
  const res = await fetch(`https://dapi.kakao.com/v2/local/search/category.json?${qs.toString()}`, {
    headers: { Authorization: `KakaoAK ${KAKAO_KEY}` },
    signal: AbortSignal.timeout(8000),
  });
  const json = JSON.parse(await res.text());
  if (!res.ok) return [];
  return json?.documents ?? [];
}

// 카카오 후보에도 TourAPI 축 파생 규칙(TYPE_RULES/CAT2_RULES/CAT3_REFINE)을 그대로 태우기 위한 코드 힌트
// (courses.service.ts 의 KAKAO_AXES_HINT 와 동일) — 새 태깅 규칙표를 따로 만들지 않기 위함.
const KAKAO_AXES_HINT = {
  cafe: { contenttypeid: '39', cat2: 'A0502', cat3: 'A05020900' },
  food: { contenttypeid: '39', cat2: 'A0502', cat3: 'A05020100' },
} as const;

/** 카카오 검색 중심좌표 — 앵커(시작점 > 첫 필수장소) 우선, 없으면 TourAPI 후보의 중심점(courses.service.ts 와 동일 규칙). */
function pickKakaoAnchor(
  startCandidate: CourseCandidate | null,
  mustIncludeCandidates: CourseCandidate[],
  areaCandidates: CourseCandidate[],
): { lat: number; lng: number } | null {
  const anchor = startCandidate ?? mustIncludeCandidates[0];
  if (anchor) {
    const lat = Number(anchor.item.mapy);
    const lng = Number(anchor.item.mapx);
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  }
  const coords = areaCandidates
    .map((c) => ({ lat: Number(c.item.mapy), lng: Number(c.item.mapx) }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  if (!coords.length) return null;
  return {
    lat: coords.reduce((s, p) => s + p.lat, 0) / coords.length,
    lng: coords.reduce((s, p) => s + p.lng, 0) / coords.length,
  };
}

/** 카카오 카페(CE7)·음식점(FD6) 후보 수집 → cafe/food lane(결정 S-2/S-3/S-5, courses.service.ts 와 동일 로직). */
async function collectKakaoCandidates(anchor: { lat: number; lng: number }, areaCode: number): Promise<CourseCandidate[]> {
  const x = String(anchor.lng);
  const y = String(anchor.lat);
  const [cafeItems, foodItems] = await Promise.all([
    kakaoCall('CE7', x, y, 20000).catch(() => []),
    kakaoCall('FD6', x, y, 20000).catch(() => []),
  ]);

  const out: CourseCandidate[] = [];
  const seen = new Set<string>();
  for (const { lane, items } of [
    { lane: 'cafe' as const, items: cafeItems },
    { lane: 'food' as const, items: foodItems },
  ]) {
    for (const p of items) {
      const contentid = `kakao_${p.id}`;
      if (seen.has(contentid)) continue;
      const item = {
        contentid,
        title: p.place_name,
        addr1: p.road_address_name || p.address_name || '',
        mapx: p.x,
        mapy: p.y,
        areacode: areaCode,
        source: 'kakao' as const,
        kakaoCategoryName: p.category_name, // QA 버그3-② dedup 용(course-assembly.ts capSimilarSubcategory) — courses.service.ts 와 동일
        ...KAKAO_AXES_HINT[lane],
      };
      if (isExcludedCandidate(item, 'kakao') || !item.mapx || !item.mapy) continue;
      seen.add(contentid);
      const axes = deriveAxesFromCategory(item);
      const tag = classifyPlace(item, p.category_name);
      out.push({ item, axes, category: tag.category, moods: tag.moods, lane });
    }
  }
  return out;
}

function toCourseCandidate(item: Record<string, any>, overview?: string | null): CourseCandidate {
  const axes = deriveAxesFromCategory(item);
  const tag = classifyPlace(item, overview);
  return { item, axes, category: tag.category, moods: tag.moods, lane: laneOf(axes) };
}

function toScoredCandidate(cand: CourseCandidate, result: CourseScoreResult, pinned = false): ScoredCandidate {
  return {
    contentId: cand.item.contentid,
    lat: Number(cand.item.mapy),
    lng: Number(cand.item.mapx),
    pinned,
    candidate: cand,
    result,
  };
}

/** courses.service.ts 의 scoreKeywordMatch 와 동일(QA 버그1) — 하네스가 별도 구현을 복제해서 들고 있어 같이 고침. */
function scoreKeywordMatch(keyword: string, place: Record<string, any>): number {
  const title = String(place.title ?? '');
  // 접두일치 단계를 따로 두면 "불국사" 검색 시 "불국사(서울)"가 "경주 불국사"를 이겨버리는 회귀가 있었음
  // (courses.service.ts scoreKeywordMatch 와 동일 — QA 버그1 검증 중 발견).
  let score = title === keyword ? 100 : 30;

  score += KEYWORD_TYPE_FIT[String(place.contenttypeid)] ?? 0;
  if (String(place.contenttypeid) === '38' && /(입구점|사거리점|역점|\d+호점|점)$/.test(title)) score -= 30;
  return score;
}

/** 키워드로 실제 장소 하나 찾아서 CourseCandidate 로(liked/mustInclude/start 공용). 좌표 없으면 스킵. */
async function resolveKeyword(keyword: string): Promise<CourseCandidate | null> {
  const found = await call('searchKeyword2', { numOfRows: 10, pageNo: 1, arrange: 'A', keyword });
  const candidates = found.items.filter((p) => KEYWORD_PLACE_TYPES.has(String(p.contenttypeid)) && !isExcludedCandidate(p) && p.mapx && p.mapy);
  if (!candidates.length) return null;
  const place = candidates.reduce((best, cur) => (scoreKeywordMatch(keyword, cur) > scoreKeywordMatch(keyword, best) ? cur : best));
  const detail = await call('detailCommon2', { contentId: place.contentid, overviewYN: 'Y' });
  const overview = detail.items[0]?.overview as string | undefined;
  return toCourseCandidate(place, overview);
}

async function collectAreaCandidates(areaCode: number, rows: string, types: string[]): Promise<CourseCandidate[]> {
  const collected: Record<string, any>[] = [];
  for (const t of types) {
    const r = await call('areaBasedList2', { numOfRows: rows, pageNo: 1, arrange: 'P', areaCode, contentTypeId: t });
    collected.push(...r.items);
  }
  const byId = new Map<string, Record<string, any>>();
  for (const it of collected) if (it.contentid && !byId.has(it.contentid) && !isExcludedCandidate(it) && it.mapx && it.mapy) byId.set(it.contentid, it);
  return [...byId.values()].map((it) => toCourseCandidate(it));
}

/** Stage0 콜드스타트 판정 + (콜드스타트면) 유사 지역 안내문구(courses.service.ts 와 동일 로직, DB 카운트만 필요). */
async function coldStartNotice(areaCode: number, candidates: CourseCandidate[]): Promise<string | undefined> {
  const [tripCount, courseCount] = await Promise.all([
    prisma.trip.count({ where: { areaCode } }),
    prisma.course.count({ where: { targetArea: areaCode } }),
  ]);
  if (!isColdStart(tripCount, courseCount)) return undefined;

  const targetProfile = {
    areaCode,
    categoryDist: computeCategoryDist(candidates.map((c) => c.category)),
    scale: Math.min(1, candidates.length / 60),
  };
  const refProfiles = [];
  for (const ref of REFERENCE_AREAS.filter((a) => a !== areaCode)) {
    const refCands = await collectAreaCandidates(ref, '8', ['12', '14', '28']);
    refProfiles.push({ areaCode: ref, categoryDist: computeCategoryDist(refCands.map((c) => c.category)), scale: Math.min(1, refCands.length / 60) });
  }
  const overrides = await prisma.regionSimilarityOverride.findMany({ where: { fromArea: areaCode } });
  const similar = findSimilarRegion(targetProfile, refProfiles, overrides);
  return similar
    ? `이 지역은 아직 여행 기록이 적어요. 성격이 비슷한 지역(areaCode=${similar.areaCode}, 유사도 ${similar.score.toFixed(2)}) 코스를 참고해보세요.`
    : '이 지역은 아직 여행 기록이 적어요.';
}

async function runScenario(s: Scenario) {
  const types = s.types ?? ['12', '14', '28'];
  const rows = String(s.rows ?? 12);
  const transport: Transport = s.transport ?? 'car';
  const days = s.days ?? 1;

  const candidates = await collectAreaCandidates(s.area, rows, types);
  const notice = await coldStartNotice(s.area, candidates).catch((e) => {
    console.log(`  [경고] ${s.id} 콜드스타트 판정 실패(DB 미기동?): ${e.message ?? e}`);
    return undefined;
  });

  let likedMoods: Mood[][] = [];
  let likedInfo: { title: string; category: Category; moods: Mood[] } | null = null;
  if (s.liked) {
    const liked = await resolveKeyword(s.liked);
    if (liked) {
      likedMoods = [liked.moods];
      likedInfo = { title: liked.item.title, category: liked.category, moods: liked.moods };
    }
  }

  const mustIncludeCandidates = (await Promise.all((s.mustInclude ?? []).map(resolveKeyword))).filter((c): c is CourseCandidate => !!c);
  const startCandidate = s.start ? await resolveKeyword(s.start) : null;

  // 카카오 카페·맛집(결정 S-2/S-3) — 앵커(시작점>첫 필수장소) 우선, 없으면 TourAPI 후보 중심점(courses.service.ts 와 동일).
  const kakaoAnchor = pickKakaoAnchor(startCandidate, mustIncludeCandidates, candidates);
  const kakaoCandidates = kakaoAnchor ? await collectKakaoCandidates(kakaoAnchor, s.area).catch(() => []) : [];
  const allCandidates = [...candidates, ...kakaoCandidates];

  const target = targetMoodVector(s.mood, likedMoods);
  const ctx = {
    themePrefs: s.theme,
    categoryPrefs: s.category,
    targetMood: target,
    targetAreaCode: s.area,
    season: seasonOf(new Date().getMonth() + 1),
    popCount: 0,
    maxPop: 0, // SavedPlace 집계는 DB 연결 필요 — 이 스크립트는 스코어링+조립 로직만 검증
  };

  // Stage2+3 — 전체 후보(TourAPI+카카오) 랭킹(회귀·개별 점수 비교용, 항상 전량 출력)
  const scored = allCandidates.map((c) => ({ c, r: scoreCourseCandidate(c, ctx) })).sort((a, b) => b.r.score - a.r.score);
  const ranking = scored.map(({ c, r }, i) => ({
    rank: i + 1,
    score: Number(r.score.toFixed(3)),
    lane: c.lane + (r.attractionLane ? '*' : ''),
    category: c.category,
    moods: c.moods,
    title: c.item.title,
    contentId: c.item.contentid,
    source: c.item.source ?? 'tour',
  }));

  // Stage4+5 — 실제 조립된 코스(day/order/lane까지, 검수자가 눈으로 보는 최종 산출물)
  const pinnedIds = new Set(mustIncludeCandidates.map((c) => c.item.contentid));
  const startId = startCandidate?.item.contentid;
  const pool = allCandidates
    .filter((c) => !pinnedIds.has(c.item.contentid) && c.item.contentid !== startId)
    .map((c) => toScoredCandidate(c, scoreCourseCandidate(c, ctx)));
  const pinned = mustIncludeCandidates.map((c) => toScoredCandidate(c, scoreCourseCandidate(c, ctx), true));
  const startPlace = startCandidate ? toScoredCandidate(startCandidate, scoreCourseCandidate(startCandidate, ctx), true) : undefined;
  const course = assembleCourse({ pinned, pool, startPlace, days, transport, notice, algoVersion: DEFAULT_ALGO_VERSION });

  return {
    id: s.id,
    label: s.label,
    condition: {
      area: s.area,
      theme: s.theme,
      mood: s.mood,
      category: s.category,
      liked: s.liked || null,
      mustInclude: s.mustInclude ?? [],
      start: s.start ?? null,
      transport,
      days,
    },
    likedInfo,
    kakaoAnchorUsed: kakaoAnchor,
    kakaoCandidateCount: kakaoCandidates.length,
    candidateCount: scored.length,
    course, // { items: [{day, order, lane, category, moods, reason, score, parts, ...}], days, notice }
    ranking,
  };
}

type ScenarioResult = Awaited<ReturnType<typeof runScenario>>;

/** 찜 변경 전(base)/후(changed) 랭킹을 contentId 기준으로 비교 — 새 등장/순위이동을 표시 */
function diffRanking(base: ScenarioResult, changed: ScenarioResult) {
  const beforeRankById = new Map(base.ranking.map((r) => [r.contentId, r.rank]));
  return changed.ranking.map((r) => {
    const beforeRank = beforeRankById.get(r.contentId) ?? null;
    return { ...r, beforeRank, rankDelta: beforeRank == null ? null : beforeRank - r.rank };
  });
}

async function main() {
  const { scenarios, likedChanges = [] } = JSON.parse(readFileSync(DATA_PATH, 'utf-8')) as {
    scenarios: Scenario[];
    likedChanges?: LikedChange[];
  };

  const results: ScenarioResult[] = [];
  for (const s of scenarios) {
    console.log(`[${s.id}] ${s.label} 실행 중...`);
    results.push(await runScenario(s));
  }

  const likedChangeResults = [];
  for (const lc of likedChanges) {
    const baseScenario = scenarios.find((s) => s.id === lc.basedOn);
    const baseResult = results.find((r) => r.id === lc.basedOn);
    if (!baseScenario || !baseResult) {
      console.log(`[${lc.id}] basedOn="${lc.basedOn}" 시나리오를 찾을 수 없어 스킵`);
      continue;
    }
    console.log(`[${lc.id}] ${lc.label} 실행 중...`);
    const changed = await runScenario({ ...baseScenario, id: lc.id, label: lc.label, liked: lc.liked });
    likedChangeResults.push({
      id: lc.id,
      label: lc.label,
      basedOn: lc.basedOn,
      likedInfo: changed.likedInfo,
      course: changed.course,
      ranking: diffRanking(baseResult, changed),
    });
  }

  mkdirSync(join(__dirname, '../outputs/results'), { recursive: true });
  writeFileSync(
    OUTPUT_PATH,
    JSON.stringify(
      {
        _comment:
          '생성 산출물(자동 재생성됨)이지만 코드 없이 검수 가능하도록 커밋하는 스냅샷 — npm run course:scenarios 로 갱신. ' +
          'course = 실제 조립된 코스(day/order/lane/category/moods/reason 포함, Stage0~5 전체 실행), ranking = 후보 전체 평탄 점수 목록(회귀·세부비교용).',
        generatedAt: new Date().toISOString(),
        results,
        likedChangeResults,
      },
      null,
      2,
    ),
  );
  console.log(`\n${results.length}개 시나리오 + ${likedChangeResults.length}개 찜 변경 비교 완료 → ${OUTPUT_PATH}`);
}

main()
  .catch((e) => {
    console.error(e.message ?? e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
