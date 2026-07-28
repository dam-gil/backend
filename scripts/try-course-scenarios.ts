/**
 * B9 Stage 2+3(분류+점수화) 다중 시나리오 회귀 테스트.
 * data/course-scenarios.json 을 읽어 각 시나리오를 실 TourAPI 데이터로 돌리고
 * outputs/results/course_scenarios.json 에 결과를 남긴다.
 *
 * 코드를 고치지 않고 시나리오만 늘리려면: data/course-scenarios.json 의
 * scenarios 배열에 항목을 추가하고 다시 실행하면 됨.
 *
 * 사용법 (backend/ 디렉터리에서):
 *   npm run course:scenarios
 */
import 'dotenv/config';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { classifyPlace, deriveAxesFromCategory, isExcludedCandidate, seasonOf, Category, Mood } from '../src/modules/recommend/tag-rules';
import { laneOf, scoreCourseCandidate, targetMoodVector, CourseCandidate } from '../src/modules/recommend/course-score';

const KEY = process.env.TOUR_API_KEY!;
const BASE = 'https://apis.data.go.kr/B551011/KorService2';

const DATA_PATH = join(__dirname, '../data/course-scenarios.json');
const OUTPUT_PATH = join(__dirname, '../outputs/results/course_scenarios.json');

interface Scenario {
  id: string;
  label: string;
  area: number;
  theme: string[];
  mood: Mood[];
  category: Category[];
  liked?: string;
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

async function runScenario(s: Scenario) {
  const types = s.types ?? ['12', '14', '28'];
  const rows = String(s.rows ?? 12);

  const collected: Record<string, any>[] = [];
  for (const t of types) {
    const r = await call('areaBasedList2', { numOfRows: rows, pageNo: 1, arrange: 'P', areaCode: s.area, contentTypeId: t });
    collected.push(...r.items);
  }
  const byId = new Map<string, Record<string, any>>();
  for (const it of collected) if (it.contentid && !byId.has(it.contentid) && !isExcludedCandidate(it)) byId.set(it.contentid, it);

  let likedMoods: Mood[][] = [];
  let likedInfo: { title: string; category: Category; moods: Mood[] } | null = null;
  if (s.liked) {
    const found = await call('searchKeyword2', { numOfRows: 1, pageNo: 1, arrange: 'A', keyword: s.liked });
    const place = found.items[0];
    if (place) {
      const detail = await call('detailCommon2', { contentId: place.contentid, overviewYN: 'Y' });
      const overview = detail.items[0]?.overview as string | undefined;
      const tag = classifyPlace(place, overview);
      likedMoods = [tag.moods];
      likedInfo = { title: place.title, category: tag.category, moods: tag.moods };
    }
  }

  const target = targetMoodVector(s.mood, likedMoods);

  const candidates: CourseCandidate[] = [...byId.values()].map((item) => {
    const axes = deriveAxesFromCategory(item);
    const tag = classifyPlace(item);
    return { item, axes, category: tag.category, moods: tag.moods, lane: laneOf(axes) };
  });

  const ctx = {
    themePrefs: s.theme,
    categoryPrefs: s.category,
    targetMood: target,
    targetAreaCode: s.area,
    season: seasonOf(new Date().getMonth() + 1),
    popCount: 0,
    maxPop: 0, // SavedPlace 집계는 DB 연결 필요 — 이 스크립트는 스코어링 로직만 검증
  };

  const scored = candidates
    .map((c) => ({ c, r: scoreCourseCandidate(c, ctx) }))
    .sort((a, b) => b.r.score - a.r.score);

  return {
    id: s.id,
    label: s.label,
    condition: { area: s.area, theme: s.theme, mood: s.mood, category: s.category, liked: s.liked || null },
    likedInfo,
    candidateCount: scored.length,
    ranking: scored.map(({ c, r }, i) => ({
      rank: i + 1,
      score: Number(r.score.toFixed(3)),
      lane: c.lane + (r.attractionLane ? '*' : ''),
      category: c.category,
      moods: c.moods,
      title: c.item.title,
      contentId: c.item.contentid,
    })),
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
      ranking: diffRanking(baseResult, changed),
    });
  }

  mkdirSync(join(__dirname, '../outputs/results'), { recursive: true });
  writeFileSync(
    OUTPUT_PATH,
    JSON.stringify({ generatedAt: new Date().toISOString(), results, likedChangeResults }, null, 2),
  );
  console.log(`\n${results.length}개 시나리오 + ${likedChangeResults.length}개 찜 변경 비교 완료 → ${OUTPUT_PATH}`);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
