/**
 * B9 로컬 실험용 웹 UI — 탭 두 개.
 *   ① 빠른 점수 테스트: Stage 2(분류)+Stage 3(점수화)만, DB 없이 랭킹만 봄
 *   ② 전체 코스 생성: Stage 0~6 전부, 실 DB(Course/CourseEvent) 저장까지
 * 둘 다 실 TourAPI 데이터로 동작. 외부 공개용 아님 — 로컬에서만 띄우고 localhost 로만 접속.
 *
 * 사용법: npm run course:ui  →  http://localhost:4321 브라우저로 열기
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('course:ui');
import * as http from 'http';
import { URL } from 'url';
import { PrismaClient } from '@prisma/client';
import { classifyPlace, deriveAxesFromCategory, isExcludedCandidate, seasonOf, Category, Mood } from '../src/modules/recommend/tag-rules';
import { CourseCandidate, laneOf, scoreCourseCandidate, targetMoodVector } from '../src/modules/recommend/course-score';
import { ScoredCandidate, assembleCourse } from '../src/modules/recommend/course-assembly';
import { computeCategoryDist, dataScore, findSimilarRegion, isColdStart } from '../src/modules/recommend/region-similarity';
import { DEFAULT_ALGO_VERSION, Transport } from '../src/modules/recommend/course.config';

const KEY = process.env.TOUR_API_KEY ?? '';
const TOUR_BASE = 'https://apis.data.go.kr/B551011/KorService2';
const PORT = Number(process.env.COURSE_UI_PORT ?? 4321);
// 별도 PrismaClient 로 PGlite 공유 연결에 붙을 때 prepared-statement 오염 방지(세션 메모리 참고)
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}&pgbouncer=true` });

async function callTour(op: string, params: Record<string, string | number | undefined>) {
  if (!KEY) throw new Error('.env 에 TOUR_API_KEY 가 없음');
  const qs = new URLSearchParams({ serviceKey: KEY, MobileOS: 'ETC', MobileApp: 'Triplog', _type: 'json' });
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') qs.set(k, String(v));
  const res = await fetch(`${TOUR_BASE}/${op}?${qs.toString()}`, { signal: AbortSignal.timeout(20000) });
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
  return { contentId: cand.item.contentid, lat: Number(cand.item.mapy), lng: Number(cand.item.mapx), pinned, candidate: cand, result };
}

const PLACE_TYPES = new Set(['12', '14', '28', '38']);

async function resolveKeyword(keyword: string): Promise<CourseCandidate | null> {
  const found = await callTour('searchKeyword2', { numOfRows: 5, pageNo: 1, arrange: 'A', keyword });
  const place = found.items.find((p) => PLACE_TYPES.has(String(p.contenttypeid)) && !isExcludedCandidate(p) && p.mapx && p.mapy);
  if (!place) return null;
  const detail = await callTour('detailCommon2', { contentId: place.contentid, overviewYN: 'Y' });
  const overview = detail.items[0]?.overview as string | undefined;
  const axes = deriveAxesFromCategory(place);
  const tag = classifyPlace(place, overview);
  return { item: place, axes, category: tag.category, moods: tag.moods, lane: laneOf(axes) };
}

async function collectAreaCandidates(areaCode: number, rows: string): Promise<CourseCandidate[]> {
  const types = ['12', '14', '28'];
  const collected: Record<string, any>[] = [];
  for (const t of types) {
    const r = await callTour('areaBasedList2', { numOfRows: rows, pageNo: 1, arrange: 'P', areaCode, contentTypeId: t });
    collected.push(...r.items);
  }
  const byId = new Map<string, Record<string, any>>();
  for (const it of collected) if (it.contentid && !byId.has(it.contentid) && !isExcludedCandidate(it) && it.mapx && it.mapy) byId.set(it.contentid, it);
  return [...byId.values()].map(toCourseCandidate);
}

// ── ① 빠른 점수 테스트 (Stage 2+3만) ─────────────────────────────
async function runScore(q: URLSearchParams) {
  const areaCode = Number(q.get('area') ?? 35);
  const themePrefs = (q.get('theme') ?? '').split(',').filter(Boolean);
  const moodPrefs = (q.get('mood') ?? '').split(',').filter(Boolean) as Mood[];
  const categoryPrefs = (q.get('category') ?? '').split(',').filter(Boolean) as Category[];
  const rows = q.get('rows') ?? '12';
  const liked = (q.get('liked') ?? '').trim();

  const candidates = await collectAreaCandidates(areaCode, rows);

  let likedMoods: Mood[][] = [];
  let likedInfo: { title: string; category: Category; moods: Mood[] } | null = null;
  if (liked) {
    const found = await resolveKeyword(liked);
    if (found) {
      likedMoods = [found.moods];
      likedInfo = { title: found.item.title, category: found.category, moods: found.moods };
    }
  }

  const target = targetMoodVector(moodPrefs, likedMoods);
  const ctx = {
    themePrefs,
    categoryPrefs,
    targetMood: target,
    targetAreaCode: areaCode,
    season: seasonOf(new Date().getMonth() + 1),
    popCount: 0,
    maxPop: 0, // SavedPlace 집계는 DB 연결 필요 — 이 탭은 스코어링 로직만 검증
  };

  const scored = candidates
    .map((c) => {
      const r = scoreCourseCandidate(c, ctx);
      return { title: c.item.title, lane: c.lane, attractionLane: r.attractionLane, category: c.category, moods: c.moods, score: r.score, parts: r.parts };
    })
    .sort((a, b) => b.score - a.score);

  return { likedInfo, count: scored.length, results: scored };
}

// ── ② 전체 코스 생성 (Stage 0~6) ─────────────────────────────────
const REFERENCE_AREAS = [1, 6, 39]; // 서울·부산·제주(고정 소수 — 쿼터 절약, 전국 사전계산은 이번 범위 아님)

async function runFullPipeline(q: URLSearchParams) {
  const areaCode = Number(q.get('area') ?? 35);
  const themePrefs = (q.get('theme') ?? '').split(',').filter(Boolean);
  const moodPrefs = (q.get('mood') ?? '').split(',').filter(Boolean) as Mood[];
  const categoryPrefs = (q.get('category') ?? '').split(',').filter(Boolean) as Category[];
  const likedKeywords = (q.get('liked') ?? '').split(',').filter(Boolean);
  const mustIncludeKeywords = (q.get('mustInclude') ?? '').split(',').filter(Boolean);
  const startKeyword = (q.get('start') ?? '').trim();
  const transport = (q.get('transport') ?? 'car') as Transport;
  const days = Number(q.get('days') ?? 1);
  const userId = BigInt(q.get('userId') ?? '1');
  const rows = q.get('rows') ?? '10';

  const candidates = await collectAreaCandidates(areaCode, rows);

  const [tripCount, courseCount] = await Promise.all([
    prisma.trip.count({ where: { areaCode } }),
    prisma.course.count({ where: { targetArea: areaCode } }),
  ]);
  const cold = isColdStart(tripCount, courseCount);

  let notice: string | undefined;
  let similarRegion: { areaCode: number; score: number } | undefined;
  if (cold) {
    const targetProfile = {
      areaCode,
      categoryDist: computeCategoryDist(candidates.map((c) => c.category)),
      scale: Math.min(1, candidates.length / 60),
    };
    const refProfiles = [];
    for (const ref of REFERENCE_AREAS.filter((a) => a !== areaCode)) {
      const refCands = await collectAreaCandidates(ref, '8');
      refProfiles.push({ areaCode: ref, categoryDist: computeCategoryDist(refCands.map((c) => c.category)), scale: Math.min(1, refCands.length / 60) });
    }
    const overrides = await prisma.regionSimilarityOverride.findMany({ where: { fromArea: areaCode } });
    const similar = findSimilarRegion(targetProfile, refProfiles, overrides);
    similarRegion = similar ?? undefined;
    notice = similar
      ? `이 지역은 아직 여행 기록이 적어요. 성격이 비슷한 지역(areaCode=${similar.areaCode}, 유사도 ${similar.score.toFixed(2)}) 코스를 참고해보세요.`
      : '이 지역은 아직 여행 기록이 적어요.';
  }

  const likedCandidates = (await Promise.all(likedKeywords.map(resolveKeyword))).filter((c): c is CourseCandidate => !!c);
  const mustIncludeCandidates = (await Promise.all(mustIncludeKeywords.map(resolveKeyword))).filter((c): c is CourseCandidate => !!c);
  const startCandidate = startKeyword ? await resolveKeyword(startKeyword) : null;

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

  const course = assembleCourse({ pinned, pool, startPlace, days, transport, notice, algoVersion: DEFAULT_ALGO_VERSION });

  const saved = await prisma.course.create({
    data: { userId, targetArea: areaCode, transport, days: course.days, items: course.items as any, notice: course.notice },
  });
  await prisma.courseEvent.create({ data: { courseId: saved.id, userId, type: 'shown', payload: { count: course.items.length } } });

  const dayGroups = Array.from({ length: course.days }, (_, i) => ({
    day: i + 1,
    items: course.items.filter((it) => it.day === i + 1),
  }));

  return {
    cold,
    tripCount,
    courseCount,
    similarRegion,
    notice: course.notice,
    likedInfo: likedCandidates.map((c) => ({ title: c.item.title, category: c.category, moods: c.moods })),
    mustIncludeInfo: mustIncludeCandidates.map((c) => c.item.title),
    startInfo: startCandidate?.item.title,
    days: dayGroups,
    savedCourseId: saved.id.toString(),
  };
}

const HTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<title>B9 코스 생성 실험</title>
<style>
  body { font-family: -apple-system, sans-serif; max-width: 980px; margin: 24px auto; padding: 0 16px; color: #1a1a1a; }
  fieldset { border: 1px solid #ddd; border-radius: 8px; margin-bottom: 12px; padding: 10px 14px; }
  legend { font-weight: 600; padding: 0 6px; }
  label { display: inline-flex; align-items: center; gap: 4px; margin: 3px 10px 3px 0; font-size: 13px; }
  input[type=text], input[type=number], select { padding: 4px 6px; border: 1px solid #ccc; border-radius: 4px; }
  button { padding: 8px 18px; border-radius: 6px; border: none; background: #2563eb; color: white; font-weight: 600; cursor: pointer; }
  button:hover { background: #1d4ed8; }
  table { border-collapse: collapse; width: 100%; margin-top: 14px; font-size: 13px; }
  th, td { border-bottom: 1px solid #eee; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f7f7f8; position: sticky; top: 0; }
  .lane-sight, .lane-culture, .lane-festival { color: #0f766e; font-weight: 600; }
  .bar { height: 8px; background: #dbeafe; border-radius: 4px; overflow: hidden; width: 100px; display: inline-block; vertical-align: middle; margin-right: 6px; }
  .bar > span { display: block; height: 100%; background: #2563eb; }
  .liked-box { background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 6px; padding: 8px 12px; margin: 10px 0; font-size: 13px; }
  .err { color: #b91c1c; }
  .hint { color: #777; font-size: 12px; }
  .notice { background: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 10px 14px; margin: 12px 0; font-size: 13px; }
  .day-card { border: 1px solid #e5e7eb; border-radius: 10px; margin: 14px 0; overflow: hidden; }
  .day-head { background: #111827; color: white; padding: 8px 14px; font-weight: 600; }
  .stop { display: flex; gap: 10px; padding: 10px 14px; border-top: 1px solid #f0f0f0; }
  .stop:first-child { border-top: none; }
  .stop-order { flex: 0 0 24px; font-weight: 700; color: #2563eb; }
  .stop-thumb { flex: 0 0 64px; width: 64px; height: 64px; border-radius: 6px; object-fit: cover; background: #f0f0f0; }
  .stop-body { flex: 1; }
  .stop-title { font-weight: 600; }
  .badge { display: inline-block; font-size: 11px; padding: 1px 6px; border-radius: 999px; margin-left: 6px; }
  .badge-pinned { background: #fee2e2; color: #b91c1c; }
  .badge-lane { background: #e0f2fe; color: #075985; }
  .badge-cat { background: #ede9fe; color: #5b21b6; }
  .reason { color: #555; font-size: 13px; margin-top: 2px; }
  .addr { color: #888; font-size: 12px; margin-top: 2px; }
  .detail-toggle { font-size: 11px; color: #2563eb; cursor: pointer; margin-top: 4px; display: inline-block; }
  .parts { display: none; font-size: 11px; color: #555; margin-top: 4px; background: #fafafa; padding: 6px 8px; border-radius: 4px; }
  .parts.open { display: block; }
  .saved { margin-top: 14px; font-size: 13px; color: #15803d; }
  .tabs { display: flex; gap: 6px; margin-bottom: 14px; }
  .tab-btn { padding: 8px 16px; border-radius: 8px 8px 0 0; border: 1px solid #ddd; border-bottom: none; background: #f3f4f6; cursor: pointer; font-size: 13px; }
  .tab-btn.active { background: white; font-weight: 700; border-color: #2563eb; color: #2563eb; }
  .tab-panel { display: none; }
  .tab-panel.active { display: block; }
</style>
</head>
<body>
<h2>B9 코스 생성 실험</h2>

<div class="tabs">
  <div class="tab-btn active" data-tab="score">① 빠른 점수 테스트 (Stage 2+3)</div>
  <div class="tab-btn" data-tab="full">② 전체 코스 생성 (Stage 0~6)</div>
</div>

<div id="panel-score" class="tab-panel active">
<p class="hint">DB 미연결 — 인기(pop) 항목은 항상 0. 랭킹만 보고 싶을 때(빠름).</p>
<form id="f-score">
  <fieldset>
    <legend>지역 (areaCode)</legend>
    <select name="area">
      <option value="1">서울(1)</option><option value="6">부산(6)</option><option value="4">대구(4)</option>
      <option value="2">인천(2)</option><option value="5">광주(5)</option><option value="3">대전(3)</option>
      <option value="31">경기(31)</option><option value="32">강원(32)</option><option value="33">충북(33)</option>
      <option value="34">충남(34)</option><option value="35" selected>경북(35)</option><option value="36">경남(36)</option>
      <option value="37">전북(37)</option><option value="38">전남(38)</option><option value="39">제주(39)</option>
    </select>
    <label>후보수 <input type="number" name="rows" value="12" min="1" max="30" style="width:52px"/></label>
  </fieldset>
  <fieldset>
    <legend>themePrefs</legend>
    ${['자연','바다','산','역사','사찰','문화','액티비티','체험'].map(t=>`<label><input type="checkbox" name="theme" value="${t}" ${['자연','역사'].includes(t)?'checked':''}/>${t}</label>`).join('')}
  </fieldset>
  <fieldset>
    <legend>moodPrefs</legend>
    ${['조용한','북적이는','로컬','핫플','인스타감성','전통적','자연친화'].map(m=>`<label><input type="checkbox" name="mood" value="${m}" ${['조용한','자연친화'].includes(m)?'checked':''}/>${m}</label>`).join('')}
  </fieldset>
  <fieldset>
    <legend>categoryPrefs</legend>
    ${['자연','역사문화','액티비티','힐링'].map(c=>`<label><input type="checkbox" name="category" value="${c}" ${['자연','역사문화'].includes(c)?'checked':''}/>${c}</label>`).join('')}
  </fieldset>
  <fieldset>
    <legend>찜한 장소 (선택, 키워드)</legend>
    <input type="text" name="liked" placeholder="예: 불국사" style="width:220px" />
  </fieldset>
  <button type="submit">실행</button>
  <span id="status-score" class="hint"></span>
</form>
<div id="out-score"></div>
</div>

<div id="panel-full" class="tab-panel">
<p class="hint">실행할 때마다 실 TourAPI 호출 + 실 DB(Course/CourseEvent) 저장이 일어남.</p>
<form id="f-full">
  <fieldset>
    <legend>지역 · 이동수단 · 일수</legend>
    <select name="area">
      <option value="1">서울(1)</option><option value="6">부산(6)</option><option value="4">대구(4)</option>
      <option value="2">인천(2)</option><option value="5">광주(5)</option><option value="3">대전(3)</option>
      <option value="31">경기(31)</option><option value="32">강원(32)</option><option value="33">충북(33)</option>
      <option value="34">충남(34)</option><option value="35" selected>경북(35)</option><option value="36">경남(36)</option>
      <option value="37">전북(37)</option><option value="38">전남(38)</option><option value="39">제주(39)</option>
    </select>
    <label>이동수단
      <select name="transport"><option value="car" selected>car(25km/60km)</option><option value="transit">transit(5km/15km)</option></select>
    </label>
    <label>일수 <input type="number" name="days" value="1" min="1" max="5" style="width:48px" /></label>
    <label>후보수 <input type="number" name="rows" value="10" min="3" max="30" style="width:52px" /></label>
  </fieldset>
  <fieldset>
    <legend>themePrefs</legend>
    ${['자연','바다','산','역사','사찰','문화','액티비티','체험'].map(t=>`<label><input type="checkbox" name="theme" value="${t}" ${['자연','역사'].includes(t)?'checked':''}/>${t}</label>`).join('')}
  </fieldset>
  <fieldset>
    <legend>moodPrefs</legend>
    ${['조용한','북적이는','로컬','핫플','인스타감성','전통적','자연친화'].map(m=>`<label><input type="checkbox" name="mood" value="${m}" ${['조용한','자연친화'].includes(m)?'checked':''}/>${m}</label>`).join('')}
  </fieldset>
  <fieldset>
    <legend>categoryPrefs</legend>
    ${['자연','역사문화','액티비티','힐링'].map(c=>`<label><input type="checkbox" name="category" value="${c}" ${['자연','역사문화'].includes(c)?'checked':''}/>${c}</label>`).join('')}
  </fieldset>
  <fieldset>
    <legend>찜한 장소 / 필수 장소 / 시작 장소 (키워드, 여러 개는 콤마)</legend>
    <label>찜 <input type="text" name="liked" placeholder="예: 불국사" style="width:180px" /></label>
    <label>필수 <input type="text" name="mustInclude" placeholder="예: 첨성대,안압지" style="width:180px" /></label>
    <label>시작 <input type="text" name="start" placeholder="예: 대릉원" style="width:140px" /></label>
  </fieldset>
  <button type="submit">코스 생성</button>
  <span id="status-full" class="hint"></span>
</form>
<div id="out-full"></div>
</div>

<script>
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('panel-' + btn.dataset.tab).classList.add('active');
  });
});

// ① 빠른 점수 테스트
const formScore = document.getElementById('f-score');
formScore.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(formScore);
  const params = new URLSearchParams();
  params.set('area', fd.get('area'));
  params.set('rows', fd.get('rows'));
  params.set('liked', fd.get('liked') || '');
  for (const key of ['theme','mood','category']) params.set(key, fd.getAll(key).join(','));

  const status = document.getElementById('status-score');
  const out = document.getElementById('out-score');
  status.textContent = '조회 중... (TourAPI 실호출)';
  out.innerHTML = '';
  try {
    const res = await fetch('/api/score?' + params.toString());
    const data = await res.json();
    if (data.error) { status.innerHTML = '<span class="err">' + data.error + '</span>'; return; }
    status.textContent = '완료 — 후보 ' + data.count + '건';
    let html = '';
    if (data.likedInfo) {
      html += '<div class="liked-box">찜한 장소: <b>' + data.likedInfo.title + '</b> → category=' + data.likedInfo.category + ', moods=[' + data.likedInfo.moods.join(', ') + ']</div>';
    }
    html += '<table><thead><tr><th>#</th><th>score</th><th></th><th>lane</th><th>category</th><th>moods</th><th>title</th><th>parts</th></tr></thead><tbody>';
    data.results.forEach((r, i) => {
      const pct = Math.round(r.score * 100);
      const parts = Object.entries(r.parts).map(([k,v]) => k + '=' + v.toFixed(2)).join(' ');
      html += '<tr><td>' + (i+1) + '</td><td>' + r.score.toFixed(3) + '</td>' +
        '<td><span class="bar"><span style="width:' + pct + '%"></span></span></td>' +
        '<td class="lane-' + r.lane + '">' + r.lane + (r.attractionLane ? '*' : '') + '</td>' +
        '<td>' + r.category + '</td><td>' + r.moods.join(', ') + '</td>' +
        '<td>' + r.title + '</td><td class="hint">' + parts + '</td></tr>';
    });
    html += '</tbody></table>';
    out.innerHTML = html;
  } catch (err) {
    status.innerHTML = '<span class="err">' + err.message + '</span>';
  }
});

// ② 전체 코스 생성
const formFull = document.getElementById('f-full');
const LANE_LABEL = { sight: '볼거리', culture: '문화', festival: '축제' };
let detailSeq = 0;

formFull.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(formFull);
  const params = new URLSearchParams();
  for (const key of ['area','transport','days','rows','liked','mustInclude','start']) params.set(key, fd.get(key) || '');
  for (const key of ['theme','mood','category']) params.set(key, fd.getAll(key).join(','));

  const status = document.getElementById('status-full');
  const out = document.getElementById('out-full');
  status.textContent = '생성 중... (실 TourAPI + DB, 몇 초 걸릴 수 있음)';
  out.innerHTML = '';
  try {
    const res = await fetch('/api/course?' + params.toString());
    const data = await res.json();
    if (data.error) { status.innerHTML = '<span class="err">' + data.error + '</span>'; return; }
    status.textContent = '완료';

    let html = '';
    if (data.notice) html += '<div class="notice">' + data.notice + '</div>';
    if (data.likedInfo?.length) {
      html += '<div class="liked-box">찜한 장소: ' + data.likedInfo.map(l => l.title + ' (' + l.category + ', ' + l.moods.join('·') + ')').join(', ') + '</div>';
    }
    if (data.mustIncludeInfo?.length || data.startInfo) {
      html += '<div class="liked-box">' +
        (data.startInfo ? '시작: <b>' + data.startInfo + '</b>  ' : '') +
        (data.mustIncludeInfo?.length ? '필수: <b>' + data.mustIncludeInfo.join(', ') + '</b>' : '') +
        '</div>';
    }

    for (const day of data.days) {
      html += '<div class="day-card"><div class="day-head">' + day.day + '일차 (' + day.items.length + '곳)</div>';
      for (const it of day.items) {
        const detailId = 'detail-' + (detailSeq++);
        const parts = Object.entries(it.parts).map(([k,v]) => k + '=' + v).join(' · ');
        html += '<div class="stop">' +
          '<div class="stop-order">' + it.order + '</div>' +
          (it.image ? '<img class="stop-thumb" src="' + it.image + '" />' : '<div class="stop-thumb"></div>') +
          '<div class="stop-body">' +
          '<div class="stop-title">' + it.title +
          (it.pinned ? '<span class="badge badge-pinned">필수/시작</span>' : '') +
          '<span class="badge badge-lane">' + (LANE_LABEL[it.lane] || it.lane) + '</span>' +
          '<span class="badge badge-cat">' + it.category + '</span>' +
          '</div>' +
          '<div class="addr">' + (it.addr1 || '주소 정보 없음') + ' · score=' + it.score + '</div>' +
          '<div class="reason">' + it.reason + (it.moods.length ? ' · 무드: ' + it.moods.join(', ') : '') + '</div>' +
          '<span class="detail-toggle" onclick="document.getElementById(\\'' + detailId + '\\').classList.toggle(\\'open\\')">점수 상세 보기</span>' +
          '<div class="parts" id="' + detailId + '">' + parts + ' · 좌표(' + it.lat.toFixed(4) + ', ' + it.lng.toFixed(4) + ') · contentId=' + it.contentId + '</div>' +
          '</div></div>';
      }
      html += '</div>';
    }

    html += '<div class="saved">Course 저장됨 — id=' + data.savedCourseId +
      ' (tripCount=' + data.tripCount + ', courseCount=' + data.courseCount + ', 콜드스타트=' + data.cold + ')</div>';

    out.innerHTML = html;
  } catch (err) {
    status.innerHTML = '<span class="err">' + err.message + '</span>';
  }
});
</script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  if (url.pathname === '/api/score') {
    try {
      const data = await runScore(url.searchParams);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    } catch (e: any) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message ?? String(e) }));
    }
    return;
  }
  if (url.pathname === '/api/course') {
    try {
      const data = await runFullPipeline(url.searchParams);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    } catch (e: any) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message ?? String(e) }));
    }
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(HTML);
});

server.listen(PORT, () => {
  console.log(`B9 코스 생성 실험 UI: http://localhost:${PORT}`);
});
