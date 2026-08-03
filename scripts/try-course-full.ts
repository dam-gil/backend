/**
 * B9 전체 파이프라인(Stage 0~6) 엔드투엔드 테스트. 실 TourAPI + 실 DB(PGlite) 로 동작.
 *
 * 사용법 (backend/ 디렉터리에서, dev-db 와 서버가 떠 있어야 함):
 *   npm run course:full -- --area=35 --theme=자연,역사 --mood=조용한,자연친화 \
 *     --liked=불국사 --mustInclude=첨성대 --start=대릉원 --transport=car --days=2 --userId=1
 *
 * 옵션:
 *   --area         TourAPI areaCode (기본 35=경북)
 *   --theme        themePrefs 콤마구분
 *   --mood         moodPrefs 콤마구분
 *   --category     categoryPrefs 콤마구분
 *   --liked        찜한 장소 키워드, 콤마구분(여러 개 가능)
 *   --mustInclude  필수 방문 장소 키워드, 콤마구분(개수 제한 없음)
 *   --start        시작 장소 키워드(선택)
 *   --transport    car|transit (기본 car)
 *   --days         코스 일수 (기본 1)
 *   --userId       DB 저장 시 사용할 userId (기본 1 — users 테이블에 실제 존재해야 FK 없이도 무방, Course 는 FK 미설정)
 *   --rows         유형별 후보 수집 개수 (기본 10)
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('course:full');
import { PrismaClient } from '@prisma/client';
import { classifyPlace, deriveAxesFromCategory, isExcludedCandidate, seasonOf, Category, Mood } from '../src/modules/recommend/tag-rules';
import { CourseCandidate, laneOf, scoreCourseCandidate, targetMoodVector } from '../src/modules/recommend/course-score';
import { ScoredCandidate, assembleCourse } from '../src/modules/recommend/course-assembly';
import { computeCategoryDist, dataScore, findSimilarRegion, isColdStart } from '../src/modules/recommend/region-similarity';
import { DEFAULT_ALGO_VERSION, Transport } from '../src/modules/recommend/course.config';

const KEY = process.env.TOUR_API_KEY!;
const BASE = 'https://apis.data.go.kr/B551011/KorService2';
// 별도 PrismaClient 로 PGlite 공유 연결에 붙을 때 prepared-statement 오염 방지(세션 메모리 참고)
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}&pgbouncer=true` });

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

function toCourseCandidate(item: Record<string, any>): CourseCandidate {
  const axes = deriveAxesFromCategory(item);
  const tag = classifyPlace(item);
  return { item, axes, category: tag.category, moods: tag.moods, lane: laneOf(axes) };
}

function toScoredCandidate(cand: CourseCandidate, result: ReturnType<typeof scoreCourseCandidate>, pinned = false): ScoredCandidate {
  return {
    contentId: cand.item.contentid,
    lat: Number(cand.item.mapy),
    lng: Number(cand.item.mapx),
    pinned,
    candidate: cand,
    result,
  };
}

const PLACE_TYPES = new Set(['12', '14', '28', '38']);
const KEYWORD_TYPE_FIT: Record<string, number> = { '12': 20, '14': 15, '28': 10, '38': -10 }; // courses.service.ts 와 동일(QA 버그1)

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

/** 키워드로 실제 장소 하나 찾아서 CourseCandidate 로. 좌표 없는 결과는 스킵. */
async function resolveKeyword(keyword: string): Promise<CourseCandidate | null> {
  const found = await call('searchKeyword2', { numOfRows: 10, pageNo: 1, arrange: 'A', keyword });
  const candidates = found.items.filter((p) => PLACE_TYPES.has(String(p.contenttypeid)) && !isExcludedCandidate(p) && p.mapx && p.mapy);
  if (!candidates.length) return null;
  const place = candidates.reduce((best, cur) => (scoreKeywordMatch(keyword, cur) > scoreKeywordMatch(keyword, best) ? cur : best));
  const detail = await call('detailCommon2', { contentId: place.contentid, overviewYN: 'Y' });
  const overview = detail.items[0]?.overview as string | undefined;
  const axes = deriveAxesFromCategory(place);
  const tag = classifyPlace(place, overview);
  return { item: place, axes, category: tag.category, moods: tag.moods, lane: laneOf(axes) };
}

// 콜드스타트 시 비교할 참고 지역(고정 소수 — 전국 사전계산 배치는 이번 테스트 범위 아님, 쿼터 절약)
const REFERENCE_AREAS = [1, 6, 39]; // 서울·부산·제주

async function collectAreaCandidates(areaCode: number, rows: string): Promise<CourseCandidate[]> {
  const types = ['12', '14', '28'];
  const collected: Record<string, any>[] = [];
  for (const t of types) {
    const r = await call('areaBasedList2', { numOfRows: rows, pageNo: 1, arrange: 'P', areaCode, contentTypeId: t });
    collected.push(...r.items);
  }
  const byId = new Map<string, Record<string, any>>();
  for (const it of collected) if (it.contentid && !byId.has(it.contentid) && !isExcludedCandidate(it) && it.mapx && it.mapy) byId.set(it.contentid, it);
  return [...byId.values()].map(toCourseCandidate);
}

async function main() {
  const args = parseArgs();
  const areaCode = Number(args.area ?? 35);
  const themePrefs = (args.theme ?? '자연,역사').split(',').filter(Boolean);
  const moodPrefs = (args.mood ?? '조용한,자연친화').split(',').filter(Boolean) as Mood[];
  const categoryPrefs = (args.category ?? '자연,역사문화').split(',').filter(Boolean) as Category[];
  const likedKeywords = (args.liked ?? '').split(',').filter(Boolean);
  const mustIncludeKeywords = (args.mustInclude ?? '').split(',').filter(Boolean);
  const startKeyword = args.start;
  const transport = (args.transport ?? 'car') as Transport;
  const days = Number(args.days ?? 1);
  const userId = BigInt(args.userId ?? '1');
  const rows = args.rows ?? '10';

  console.log(`\n=== Stage 1+2: 후보 수집 + 분류 (area=${areaCode}) ===`);
  const candidates = await collectAreaCandidates(areaCode, rows);
  console.log(`후보 ${candidates.length}건`);

  console.log(`\n=== Stage 0: 콜드스타트 판정 ===`);
  const [tripCount, courseCount] = await Promise.all([
    prisma.trip.count({ where: { areaCode } }),
    prisma.course.count({ where: { targetArea: areaCode } }),
  ]);
  const cold = isColdStart(tripCount, courseCount);
  console.log(`tripCount=${tripCount} courseCount=${courseCount} dataScore=${dataScore(tripCount, courseCount)} → ${cold ? '콜드스타트' : '데이터 충분'}`);

  let notice: string | undefined;
  if (cold) {
    const targetProfile = {
      areaCode,
      categoryDist: computeCategoryDist(candidates.map((c) => c.category)),
      scale: Math.min(1, candidates.length / 60),
    };
    const refProfiles = [];
    for (const ref of REFERENCE_AREAS.filter((a) => a !== areaCode)) {
      const refCands = await collectAreaCandidates(ref, '8'); // 참고 지역은 가볍게만 수집(쿼터 절약)
      refProfiles.push({ areaCode: ref, categoryDist: computeCategoryDist(refCands.map((c) => c.category)), scale: Math.min(1, refCands.length / 60) });
    }
    const overrides = await prisma.regionSimilarityOverride.findMany({ where: { fromArea: areaCode } });
    const similar = findSimilarRegion(targetProfile, refProfiles, overrides);
    notice = similar
      ? `이 지역은 아직 여행 기록이 적어요. 성격이 비슷한 지역(areaCode=${similar.areaCode}, 유사도 ${similar.score.toFixed(2)}) 코스를 참고해보세요.`
      : '이 지역은 아직 여행 기록이 적어요.';
    console.log(notice);
  }

  console.log(`\n=== Stage 3: 점수화 + 찜/필수장소 해석 ===`);
  const likedCandidates = (await Promise.all(likedKeywords.map(resolveKeyword))).filter((c): c is CourseCandidate => !!c);
  likedCandidates.forEach((c) => console.log(`찜한 장소: ${c.item.title} → moods=[${c.moods}]`));

  const mustIncludeCandidates = (await Promise.all(mustIncludeKeywords.map(resolveKeyword))).filter((c): c is CourseCandidate => !!c);
  mustIncludeCandidates.forEach((c) => console.log(`필수 장소(앵커): ${c.item.title}`));

  const startCandidate = startKeyword ? await resolveKeyword(startKeyword) : null;
  if (startCandidate) console.log(`시작 장소: ${startCandidate.item.title}`);

  const targetMood = targetMoodVector(moodPrefs, likedCandidates.map((c) => c.moods));
  const season = seasonOf(new Date().getMonth() + 1);
  const scoreCtx = { themePrefs, categoryPrefs, targetMood, targetAreaCode: areaCode, season, popCount: 0, maxPop: 0 };

  const pinnedIds = new Set(mustIncludeCandidates.map((c) => c.item.contentid));
  const startId = startCandidate?.item.contentid;
  const pool = candidates
    .filter((c) => !pinnedIds.has(c.item.contentid) && c.item.contentid !== startId)
    .map((c) => toScoredCandidate(c, scoreCourseCandidate(c, scoreCtx)));
  const pinned = mustIncludeCandidates.map((c) => toScoredCandidate(c, scoreCourseCandidate(c, scoreCtx), true));
  const startPlace = startCandidate ? toScoredCandidate(startCandidate, scoreCourseCandidate(startCandidate, scoreCtx), true) : undefined;

  console.log(`\n=== Stage 4+5: 동선 + 코스 조립 (transport=${transport}, days=${days}) ===`);
  const course = assembleCourse({ pinned, pool, startPlace, days, transport, notice, algoVersion: DEFAULT_ALGO_VERSION });

  console.log(`\n최종 코스 (${course.days}일, 총 ${course.items.length}곳):`);
  for (let d = 1; d <= course.days; d++) {
    console.log(`\n[${d}일차]`);
    course.items
      .filter((i) => i.day === d)
      .forEach((i) => console.log(`  ${i.order}. ${i.title}${i.pinned ? ' [필수]' : ''} (${i.lane}) — ${i.reason}`));
  }
  if (course.notice) console.log(`\n안내: ${course.notice}`);

  console.log(`\n=== Stage 6: 지표 적재 ===`);
  const saved = await prisma.course.create({
    data: {
      userId,
      targetArea: areaCode,
      transport,
      days: course.days,
      items: course.items as any,
      notice: course.notice,
    },
  });
  await prisma.courseEvent.create({ data: { courseId: saved.id, userId, type: 'shown', payload: { count: course.items.length } } });
  console.log(`Course 저장됨: id=${saved.id}, CourseEvent(shown) 적재 완료`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
