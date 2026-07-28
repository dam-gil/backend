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

export function assembleCourse(opts: {
  pinned: ScoredCandidate[]; // must-include — 이미 앵커로 확정, 점수와 무관하게 포함
  pool: ScoredCandidate[]; // 핀 제외 나머지 점수매긴 후보
  startPlace?: ScoredCandidate;
  days: number;
  transport: Transport;
  notice?: string; // Stage 0 콜드스타트 시 유사 지역 안내문구
}): AssembledCourse {
  const { pinned, pool, startPlace, days, transport, notice } = opts;

  const targetCount = Math.max(days * PLACES_PER_DAY, pinned.length + (startPlace ? 1 : 0));
  const fillCount = Math.max(0, targetCount - pinned.length - (startPlace ? 1 : 0));

  const anchors: ScoredCandidate[] = [...(startPlace ? [startPlace] : []), ...pinned];
  const anchorIds = new Set(anchors.map((a) => a.contentId));
  // 이동수단별 반경(결정 N) — 앵커(시작점+필수장소) 기준 반경 밖 후보는 채우기 단계에서 제외.
  // 앵커가 없으면 filterByRadius 가 전부 통과시킴(기준점이 없어 반경 자체가 의미 없음).
  const inRadius = filterByRadius(anchors, pool, transport) as ScoredCandidate[];
  const filled = pickDiverse(
    inRadius.filter((p) => !anchorIds.has(p.contentId)),
    fillCount,
  );

  const allPoints: ScoredCandidate[] = [...anchors, ...filled];
  const routed = routeOrder(allPoints) as ScoredCandidate[];
  const dayGroups = splitIntoDays(routed, days, transport) as ScoredCandidate[][];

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

  return { items, days: dayGroups.length, notice };
}
