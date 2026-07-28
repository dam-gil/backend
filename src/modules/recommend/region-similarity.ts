/**
 * B9 코스 생성 — Stage 0 콜드스타트 판정 + 유사 지역(결정 L·M).
 *
 * 목표 지역에 우리 서비스 자체 데이터(여행기록·저장코스)가 부족해도 코스는 목표 지역 그대로 만든다.
 * 유사 지역은 "대체"가 아니라 참고 섹션으로만 병기 — 사용자가 요청한 지역을 바꿔치기하지 않는다.
 * DB 접근은 이 파일에 안 넣음(tag-rules.ts 와 같은 원칙) — 카운트·후보는 호출부가 넘겨줌.
 */

import { Category } from './tag-rules';
import { cosineSim } from './tag-rules';
import { COLD_START, REGION_SIMILARITY_MIN } from './course.config';

// 해안 여부 — TourAPI areaCode 기준, 휴리스틱(정밀 GIS 판정 아님)
const COASTAL_AREAS = new Set([2, 6, 7, 32, 34, 35, 36, 37, 38, 39]); // 인천·부산·울산·강원·충남·경북·경남·전북·전남·제주

// 도시성 — 0(농촌)~1(대도시) 휴리스틱 상수. 인구밀도 데이터 연동 전까지 대체값.
const URBANITY_HINT: Record<number, number> = {
  1: 1.0, 6: 0.9, 4: 0.85, 2: 0.85, 5: 0.8, 3: 0.8, 7: 0.75, 8: 0.6,
  31: 0.75, 32: 0.35, 33: 0.4, 34: 0.45, 35: 0.35, 36: 0.45, 37: 0.35, 38: 0.3, 39: 0.4,
};

export interface RegionProfileInput {
  areaCode: number;
  categoryDist: Record<Category, number>; // 4종 비율 합 1.0
  scale: number; // 0~1 정규화된 후보 규모
}

/** categoryDist 순서 고정(코사인 비교용) */
const CATEGORY_ORDER: Category[] = ['자연', '역사문화', '액티비티', '힐링'];

export function isCoastal(areaCode: number): boolean {
  return COASTAL_AREAS.has(areaCode);
}

export function urbanityOf(areaCode: number): number {
  return URBANITY_HINT[areaCode] ?? 0.5;
}

/** 이미 분류된 후보들(Stage 2 결과)로 지역 categoryDist 를 집계 — 별도 라벨링 없이 자동 산출. */
export function computeCategoryDist(categories: Category[]): Record<Category, number> {
  const dist: Record<Category, number> = { 자연: 0, 역사문화: 0, 액티비티: 0, 힐링: 0 };
  if (!categories.length) return dist;
  for (const c of categories) dist[c] += 1;
  for (const k of CATEGORY_ORDER) dist[k] /= categories.length;
  return dist;
}

/** 지역 특성벡터 — [해안, 도시성, categoryDist×4, scale] */
function regionVector(p: RegionProfileInput): number[] {
  return [isCoastal(p.areaCode) ? 1 : 0, urbanityOf(p.areaCode), ...CATEGORY_ORDER.map((k) => p.categoryDist[k]), p.scale];
}

/** dataScore = UGC기록수·w1 + 저장코스수·w2. 임계 미만이면 콜드스타트. */
export function dataScore(tripCount: number, courseCount: number): number {
  return tripCount * COLD_START.wTripCount + courseCount * COLD_START.wCourseCount;
}

export function isColdStart(tripCount: number, courseCount: number): boolean {
  return dataScore(tripCount, courseCount) < COLD_START.threshold;
}

export interface SimilarRegionResult {
  areaCode: number;
  score: number;
  matchedBy: 'override' | 'cosine';
}

/**
 * 유사 지역 탐색 — 수동 오버라이드 우선(결정 M), 없으면 코사인 유사도.
 * REGION_SIMILARITY_MIN 미만이면 억지로 끼워맞추지 않고 null(안내문구 없이 진행).
 */
export function findSimilarRegion(
  target: RegionProfileInput,
  candidates: RegionProfileInput[],
  overrides: { fromArea: number; toArea: number }[],
): SimilarRegionResult | null {
  const overridden = overrides.find((o) => o.fromArea === target.areaCode);
  if (overridden) {
    const match = candidates.find((c) => c.areaCode === overridden.toArea);
    if (match) return { areaCode: match.areaCode, score: 1, matchedBy: 'override' };
  }

  const targetVec = regionVector(target);
  let best: SimilarRegionResult | null = null;
  for (const c of candidates) {
    if (c.areaCode === target.areaCode) continue;
    const score = cosineSim(targetVec, regionVector(c));
    if (score >= REGION_SIMILARITY_MIN && (!best || score > best.score)) {
      best = { areaCode: c.areaCode, score, matchedBy: 'cosine' };
    }
  }
  return best;
}
