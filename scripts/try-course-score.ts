/**
 * B9 Stage 2+3 (분류+점수화) 수동 테스트 스크립트. 실 TourAPI 데이터로 동작.
 * Course API(엔드포인트)는 아직 없음 — Prisma Course/CourseEvent 모델이 붙기 전까지 이 스크립트로 검증.
 *
 * 사용법 (backend/ 디렉터리에서):
 *   npm run course:try -- --area=35 --theme=자연,역사 --mood=조용한,자연친화 --liked=팔공산
 *
 * 옵션:
 *   --area    TourAPI areaCode (기본 35=경북)
 *   --theme   themePrefs, 콤마구분 (기본 자연,역사)
 *   --mood    moodPrefs, 콤마구분 — 조용한/북적이는/로컬/핫플/인스타감성/전통적/자연친화 (기본 조용한,자연친화)
 *   --category  categoryPrefs, 콤마구분 — 자연/역사문화/액티비티/힐링 (기본 자연,역사문화)
 *   --liked   "찜한 장소"로 취급할 키워드 (searchKeyword2 로 검색, 없으면 무드 선호만 사용)
 *   --types   후보 수집 contentTypeId, 콤마구분 (기본 12,14,28 — 음식점·카페(39)·숙박(32)는 AI 추천 범위 밖이라 기본 제외)
 *   --rows    유형별 수집 개수 (기본 12)
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('course:try');
import { classifyPlace, deriveAxesFromCategory, isExcludedCandidate, seasonOf, Category, Mood } from '../src/modules/recommend/tag-rules';
import { laneOf, scoreCourseCandidate, targetMoodVector, CourseCandidate } from '../src/modules/recommend/course-score';

const KEY = process.env.TOUR_API_KEY!;
const BASE = 'https://apis.data.go.kr/B551011/KorService2';

function parseArgs(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of process.argv.slice(2)) {
    const m = a.match(/^--([^=]+)=(.*)$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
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

async function main() {
  const args = parseArgs();
  const areaCode = Number(args.area ?? 35);
  const themePrefs = (args.theme ?? '자연,역사').split(',').filter(Boolean);
  const moodPrefs = (args.mood ?? '조용한,자연친화').split(',').filter(Boolean) as Mood[];
  const categoryPrefs = (args.category ?? '자연,역사문화').split(',').filter(Boolean) as Category[];
  const types = (args.types ?? '12,14,28').split(',').filter(Boolean);
  const rows = args.rows ?? '12';

  console.log(`조건: area=${areaCode} theme=[${themePrefs}] mood=[${moodPrefs}] category=[${categoryPrefs}]`);

  const collected: Record<string, any>[] = [];
  for (const t of types) {
    const r = await call('areaBasedList2', { numOfRows: rows, pageNo: 1, arrange: 'P', areaCode, contentTypeId: t });
    collected.push(...r.items);
  }
  const byId = new Map<string, Record<string, any>>();
  for (const it of collected) if (it.contentid && !byId.has(it.contentid) && !isExcludedCandidate(it)) byId.set(it.contentid, it);
  console.log(`후보 수집: ${byId.size}건 (--types 로 39/32 를 넣어도 하드 필터로 제외됨)`);

  // "찜한 장소" — 키워드 검색으로 실제 존재하는 장소를 찾아 무드 파생
  let likedMoods: Mood[][] = [];
  if (args.liked) {
    const found = await call('searchKeyword2', { numOfRows: 1, pageNo: 1, arrange: 'A', keyword: args.liked });
    const place = found.items[0];
    if (place) {
      const detail = await call('detailCommon2', { contentId: place.contentid, overviewYN: 'Y' });
      const overview = detail.items[0]?.overview as string | undefined;
      const tag = classifyPlace(place, overview);
      console.log(`찜한 장소: ${place.title} → category=${tag.category} moods=[${tag.moods}]`);
      likedMoods = [tag.moods];
    } else {
      console.log(`"${args.liked}" 검색 결과 없음 — 무드 선호(--mood)만 반영`);
    }
  }

  const target = targetMoodVector(moodPrefs, likedMoods);

  const candidates: CourseCandidate[] = [...byId.values()].map((item) => {
    const axes = deriveAxesFromCategory(item);
    const tag = classifyPlace(item);
    return { item, axes, category: tag.category, moods: tag.moods, lane: laneOf(axes) };
  });

  const ctx = {
    themePrefs,
    categoryPrefs,
    targetMood: target,
    targetAreaCode: areaCode,
    season: seasonOf(new Date().getMonth() + 1),
    popCount: 0,
    maxPop: 0, // SavedPlace 집계는 DB 연결 필요 — 이 스크립트는 스코어링 로직만 검증
  };

  const scored = candidates.map((c) => ({ c, r: scoreCourseCandidate(c, ctx) }));
  scored.sort((a, b) => b.r.score - a.r.score);

  console.log('\n순위\t점수\tlane\tcategory\ttitle');
  scored.forEach(({ c, r }, i) => {
    console.log(`${i + 1}\t${r.score.toFixed(3)}\t${c.lane}${r.attractionLane ? '*' : ''}\t${c.category}\t${c.item.title}`);
  });
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
