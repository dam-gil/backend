/**
 * B9 코스 생성 — Stage 5 조립. 점수(Stage 3) + 동선(Stage 4) + 콜드스타트 안내(Stage 0)를
 * 실제 "며칠·몇 번째 순서로 어디" 코스로 합친다.
 *
 * 결정 K: must-include 는 점수 보너스가 아니라 동선의 앵커로 먼저 배치하고 나머지를 사이에 채운다.
 * 추천 이유는 매칭된 축에서 규칙으로 조립(LLM 없음).
 */

import { Category, Mood } from './tag-rules';
import { CourseCandidate, CourseScoreResult } from './course-score';
import { RoutePoint, filterByRadius, routeOrder, splitIntoDays } from './course-router';
import { Transport } from './course.config';

export const PLACES_PER_DAY = 5;

export interface ScoredCandidate extends RoutePoint {
  candidate: CourseCandidate;
  result: CourseScoreResult;
}

export interface CourseItem {
  contentId: string;
  title: string;
  addr1: string;
  image: string;
  lat: number;
  lng: number;
  day: number;
  order: number;
  pinned: boolean;
  lane: string;
  category: Category;
  moods: Mood[];
  score: number;
  parts: Record<string, number>;
  reason: string;
}

export interface AssembledCourse {
  items: CourseItem[];
  days: number;
  notice?: string;
  algoVersion: string; // AI-SRV-004 — 호출부(courses.service.ts)가 ALGO_VERSION env(없으면 기본값)를 넘겨줌
}

/** 추천 이유 — 매칭된 축에서 규칙으로 조립(환각 방지, LLM 미사용) */
function buildReason(sc: ScoredCandidate): string {
  const { parts } = sc.result;
  const clauses: string[] = [];
  if (sc.pinned) clauses.push('꼭 가고 싶다고 하신 곳이에요');
  if (parts.theme >= 0.7) clauses.push(`취향(${sc.candidate.category})과 잘 맞아요`);
  if (parts.mood >= 0.7 && sc.candidate.moods.length) clauses.push(`선호 분위기(${sc.candidate.moods.slice(0, 2).join('·')})와 비슷해요`);
  if (parts.region >= 1) clauses.push('목표 지역 안에 있어요');
  if (parts.season >= 1) clauses.push('지금 계절에 가기 좋아요');
  if (!clauses.length) clauses.push('이 지역 코스에 어울려요');
  return clauses.slice(0, 2).join(', ');
}

// ── 유사 상품군 dedup(QA 버그3-②) ──────────────────────────────────────
// 같은 lane 안에 세부 업종이 동일한 후보(예: 경주 특산 빵집 변형 상호 "첨성당/불국빵/경주십원빵/
// 경주빵찰보리빵/첨성찰보리경주빵")가 다 살아남으면 하루가 사실상 같은 상품으로 도배된다.
// 처음엔 상호명 문자열 유사도(바이그램)로 시도했으나 실측 결과 신뢰할 수 없었음 — 위 다섯 상호는
// "경주"·"빵"·"첨성" 토큰을 뒤섞어 조합해서 서로 유사도가 낮게 나오는데(최대 0.44), 반대로 완전히
// 다른 브랜드가 같은 지점명을 공유하는 경우(예: "스타벅스 경주대릉원점" vs "빽다방 경주대릉원점")는
// 지점명만으로 유사도가 비슷하게 올라와 오탐 위험이 있었다. 대신 카카오가 자체 제공하는 세부
// category_name(예: "음식점 > 간식 > 제과,베이커리")의 말단 카테고리로 묶어서 같은 lane·같은 세부업종
// 후보를 점수 상위 N개로 캡 — 상호명 패턴에 기대지 않는 정확한 신호라 오탐이 없다.
const MAX_PER_SUBCATEGORY = 2;

function leafSubcategory(item: Record<string, any>): string | null {
  const raw = String(item.kakaoCategoryName ?? '').trim();
  if (!raw) return null;
  const segments = raw.split('>').map((s) => s.trim());
  return segments[segments.length - 1] || null;
}

/**
 * pinned/startPlace 는 절대 제거하지 않고, 채우기 후보(pool)에서만 같은 lane·같은 세부업종을 캡.
 * 그룹핑 후 재조립하는 대신 원본 순서를 유지한 채 초과분만 걸러낸다 — Map 그룹 순서로 새로 이어붙이면
 * pickDiverse 의 안정 정렬(동점 시 원래 순서 유지)이 흐트러져 이 dedup 과 무관한 동점 후보의 선택까지
 * 바뀌는 부작용이 있었다(회귀 확인 중 발견: 관련 없는 시나리오에서 동점 카페 후보가 다르게 뽑힘).
 */
function capSimilarSubcategory(pool: ScoredCandidate[]): ScoredCandidate[] {
  const groups = new Map<string, ScoredCandidate[]>();
  for (const sc of pool) {
    const leaf = leafSubcategory(sc.candidate.item);
    if (!leaf) continue; // 세부 카테고리 신호가 없는 후보(TourAPI 등)는 캡 대상에서 제외
    const key = `${sc.candidate.lane}::${leaf}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(sc);
  }
  const keep = new Set<ScoredCandidate>();
  for (const group of groups.values()) {
    const survivors = [...group].sort((a, b) => b.result.score - a.result.score).slice(0, MAX_PER_SUBCATEGORY);
    for (const sc of survivors) keep.add(sc);
  }
  return pool.filter((sc) => !leafSubcategory(sc.candidate.item) || keep.has(sc));
}

/** 레인 라운드로빈 다양성 선택 — recommend.service.ts 의 interleave() 와 동일 원칙(B8 코드는 건드리지 않고 여기 재구현). */
function pickDiverse(pool: ScoredCandidate[], limit: number): ScoredCandidate[] {
  const lanes: Record<string, ScoredCandidate[]> = {};
  for (const sc of pool) (lanes[sc.candidate.lane] ??= []).push(sc);
  for (const k of Object.keys(lanes)) lanes[k].sort((a, b) => b.result.score - a.result.score);

  // cafe/food 는 카카오 소스 개인화 레인(결정 S-2) — sight 다음, culture/festival 앞에 끼워 넣어
  // "볼거리→카페→식사→문화·축제" 순으로 인터리브.
  const order = ['sight', 'cafe', 'food', 'culture', 'festival'];
  const out: ScoredCandidate[] = [];
  let progressed = true;
  while (out.length < limit && progressed) {
    progressed = false;
    for (const lane of order) {
      const bucket = lanes[lane];
      if (!bucket?.length) continue;
      out.push(bucket.shift()!);
      progressed = true;
      if (out.length >= limit) break;
    }
  }
  return out;
}

// ── 하루 단위 레인 균형(QA 버그3-①) ──────────────────────────────────
// pickDiverse 는 코스 전체 기준으로만 레인을 섞고, 그 뒤 routeOrder(지리적 최근접 재배열)와
// splitIntoDays(거리·개수 컷)가 레인을 전혀 모른 채 순서를 다시 자르기 때문에, 특정 지역에 같은
// lane 이 몰려 있으면 하루 전체가 그 lane 으로만 채워지는 사례가 나왔다(예: Day 가 카페·식당 5개뿐,
// 혹은 볼거리 0개). 날짜 분할 이후 카페/식당(cafe·food) 비중 상한을 넘는 날은 다른 날의 볼거리
// (sight·culture·festival) 항목과 맞바꿔 총 일수·하루 개수는 그대로 두고 구성만 완화한다.
const FOOD_LANES = new Set(['cafe', 'food']);

function isFoodLane(sc: ScoredCandidate): boolean {
  return FOOD_LANES.has(sc.candidate.lane);
}

/**
 * 고정 상한(예: 하루 40%) 방식은 지역에 따라 볼거리 후보 자체가 적을 때(예: 앵커 반경 안에 sight/culture가
 * 단 2~3곳뿐) 모든 날짜가 동시에 상한을 넘어버려서 "받는 날도 이미 상한 초과"로 스왑을 아예 못 하는
 * 경우가 있었다(QA 버그3 실측 재현: 경주 3일 kitchensink 케이스 Day2가 여전히 5개 전부 식음료로 남음).
 * 상한값 대신 "식음료 개수가 가장 많은 날 ↔ 가장 적은 날"을 매 라운드 다시 찾아 맞바꾸는 방식으로
 * 바꿔서, 완전한 균형(상한 이내)이 불가능한 공급 부족 상황에서도 가능한 한 고르게 흩어지도록 한다.
 */
function rebalanceDaysByLane(days: ScoredCandidate[][]): ScoredCandidate[][] {
  if (days.length < 2) return days;

  for (let guard = 0; guard < days.length * PLACES_PER_DAY; guard++) {
    let maxIdx = 0;
    let minIdx = 0;
    let maxCount = -1;
    let minCount = Infinity;
    for (let i = 0; i < days.length; i++) {
      const count = days[i].filter(isFoodLane).length;
      if (count > maxCount) {
        maxCount = count;
        maxIdx = i;
      }
      if (count < minCount) {
        minCount = count;
        minIdx = i;
      }
    }
    if (maxCount - minCount < 2) break; // 더 좁혀도 한쪽을 늘리고 한쪽을 줄이는 것뿐 — 이 안이 균형 한계

    const maxDay = days[maxIdx];
    const minDay = days[minIdx];
    const foodOut = maxDay
      .map((sc, idx) => ({ sc, idx }))
      .filter((x) => isFoodLane(x.sc) && !x.sc.pinned)
      .sort((a, b) => a.sc.result.score - b.sc.result.score)[0]; // 점수 가장 낮은 것부터 내보냄
    const sightOutIdx = minDay.findIndex((sc) => !isFoodLane(sc) && !sc.pinned);
    if (!foodOut || sightOutIdx === -1) break; // 스왑할 게 더 없음(공급 자체가 한쪽에 몰림) — 무한루프 방지

    const tmp = minDay[sightOutIdx];
    minDay[sightOutIdx] = foodOut.sc;
    maxDay[foodOut.idx] = tmp;
  }
  return days;
}

export function assembleCourse(opts: {
  pinned: ScoredCandidate[]; // must-include — 이미 앵커로 확정, 점수와 무관하게 포함
  pool: ScoredCandidate[]; // 핀 제외 나머지 점수매긴 후보
  startPlace?: ScoredCandidate;
  days: number;
  transport: Transport;
  notice?: string; // Stage 0 콜드스타트 시 유사 지역 안내문구
  algoVersion: string; // AI-SRV-004 — 호출부가 ALGO_VERSION env(없으면 기본값)를 넘겨줌
}): AssembledCourse {
  const { pinned, pool, startPlace, days, transport, notice, algoVersion } = opts;

  const targetCount = Math.max(days * PLACES_PER_DAY, pinned.length + (startPlace ? 1 : 0));
  const fillCount = Math.max(0, targetCount - pinned.length - (startPlace ? 1 : 0));

  const anchors: ScoredCandidate[] = [...(startPlace ? [startPlace] : []), ...pinned];
  const anchorIds = new Set(anchors.map((a) => a.contentId));
  // 이동수단별 반경(결정 N) — 앵커(시작점+필수장소) 기준 반경 밖 후보는 채우기 단계에서 제외.
  // 앵커가 없으면 filterByRadius 가 전부 통과시킴(기준점이 없어 반경 자체가 의미 없음).
  const inRadius = filterByRadius(anchors, pool, transport) as ScoredCandidate[];
  const deduped = capSimilarSubcategory(inRadius.filter((p) => !anchorIds.has(p.contentId)));
  const filled = pickDiverse(deduped, fillCount);

  const allPoints: ScoredCandidate[] = [...anchors, ...filled];
  const routed = routeOrder(allPoints) as ScoredCandidate[];
  const dayGroups = rebalanceDaysByLane(splitIntoDays(routed, days, transport) as ScoredCandidate[][]);

  const items: CourseItem[] = [];
  dayGroups.forEach((group, dayIdx) => {
    group.forEach((sc, orderIdx) => {
      const it = sc.candidate.item;
      items.push({
        contentId: sc.contentId,
        title: it.title,
        addr1: it.addr1 ?? '',
        image: it.firstimage || it.firstimage2 || '',
        lat: sc.lat,
        lng: sc.lng,
        day: dayIdx + 1,
        order: orderIdx + 1,
        pinned: !!sc.pinned,
        lane: sc.candidate.lane,
        category: sc.candidate.category,
        moods: sc.candidate.moods,
        score: Math.round(sc.result.score * 1000) / 1000,
        parts: Object.fromEntries(Object.entries(sc.result.parts).map(([k, v]) => [k, Math.round(v * 1000) / 1000])),
        reason: buildReason(sc),
      });
    });
  });

  return { items, days: dayGroups.length, notice, algoVersion };
}
