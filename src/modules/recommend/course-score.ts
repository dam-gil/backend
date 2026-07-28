/**
 * B9 코스 생성 — Stage 3 점수화.
 *
 * 결정 H(선형 가중합) 그대로: 각 항은 계산 방식이 달라도(규칙매칭 vs 코사인) [0,1]로만 맞추면 합산 가능.
 * 숙박(32)은 소스 불문 AI 추천 범위 밖(결정 S-1, 예약 결정 영역이라 코스 스톱이 아님) — Stage 1에서 영구 제외.
 * 음식점·카페(39)는 TourAPI 소스만 제외(결정 S-3, 데이터가 얕아 신뢰도 문제) — 카카오 Local 소스는
 * courses.service.ts 에서 별도 수집돼 cafe/food lane 으로 이 파일의 점수화를 그대로 통과한다(결정 S-2/S-5).
 */

import { Axes, Category, Mood, Season, cosineSim, expandStyles, seasonMatch, themeMatch } from './tag-rules';

// Stage 3 가중치 — 설계 문서 §Stage3 초기값(합 1.00), 튜닝 대상이라 상수로 분리(결정 P)
export const COURSE_WEIGHTS = {
  theme: 0.28,
  mood: 0.22,
  region: 0.18,
  pop: 0.12,
  time: 0.1,
  season: 0.1,
};

const MOOD_ORDER: Mood[] = ['조용한', '북적이는', '로컬', '핫플', '인스타감성', '전통적', '자연친화'];

/**
 * 코스 조립 시 사용할 lane. recommend.service.ts 의 private lane() 과 동일 규칙(중복이지만 B8 코드는 건드리지 않음).
 * TourAPI 후보 전용 — 숙박은 Stage 1에서 영구 제외돼 여기 안 들어오고, 음식점·카페(39)도 TourAPI 소스는
 * 제외라 남은 유형(관광지/문화/축제)만 분류하면 된다. 카카오 소스 cafe/food 후보는 이 함수를 거치지 않고
 * courses.service.ts 에서 lane 을 직접 지정한다(둘 다 axes.type='39' 로 겹쳐 들어와 여기선 구분 못 함).
 */
export function laneOf(axes: Axes): string {
  if (axes.type === '15') return 'festival';
  if (axes.type === '14') return 'culture';
  return 'sight';
}

// category/moods 취향 매칭이 의미 있는 lane. cafe/food(카카오 소스, 결정 S-2)도 무드 유사도로
// 개인화해야 하므로 포함 — 개인편차 큰 영역일수록 개인화 가치가 크다는 결정 S 의 핵심 전제.
const ATTRACTION_LANES = new Set(['sight', 'culture', 'festival', 'activity', 'cafe', 'food']);

function moodVector(moods: Mood[]): number[] {
  return MOOD_ORDER.map((m) => (moods.includes(m) ? 1 : 0));
}

/** moodPrefs(명시 선호) + likedMoodsList(찜 장소에서 파생) → 목표 무드벡터. 후보와 코사인 비교용. */
export function targetMoodVector(moodPrefs: Mood[] | undefined, likedMoodsList: Mood[][]): number[] {
  const vectors: number[][] = [];
  if (moodPrefs?.length) vectors.push(moodVector(moodPrefs));
  for (const m of likedMoodsList) vectors.push(moodVector(m));
  if (!vectors.length) return MOOD_ORDER.map(() => 0); // 둘 다 없으면 영벡터 → cosineSim 이 중립 처리
  return MOOD_ORDER.map((_, i) => vectors.reduce((s, v) => s + v[i], 0) / vectors.length);
}

export function moodSim(target: number[], candidateMoods: Mood[]): number {
  return cosineSim(target, moodVector(candidateMoods));
}

/** category 하드필터 금지 — 매칭 안 되면 감점만, 후보 배제 없음(결정 K 의 "보너스 아님"과 같은 원칙을 역방향 적용). */
export function categoryMatch(prefs: Category[] | undefined, candidateCategory: Category): number {
  if (!prefs?.length) return 0.5;
  return prefs.includes(candidateCategory) ? 1 : 0.3;
}

export interface CourseCandidate {
  item: Record<string, any>;
  axes: Axes;
  category: Category;
  moods: Mood[];
  lane: string;
  pinned?: boolean; // must-include — 점수엔 영향 없음(결정 K), Stage4 에서 앵커로 먼저 배치
}

export interface CourseScoreContext {
  themePrefs?: string[]; // travelStyles 형식(expandStyles 로 동의어 확장)
  categoryPrefs?: Category[];
  targetMood: number[]; // targetMoodVector() 결과
  targetAreaCode: number;
  season: Season;
  popCount: number;
  maxPop: number;
}

export interface CourseScoreResult {
  score: number;
  parts: Record<string, number>;
  attractionLane: boolean;
}

/** Stage 3 진입점 — score = Σ w_i · match_i. 각 항 계산 방식이 달라도(규칙/코사인) 선형결합만 하면 됨. */
export function scoreCourseCandidate(c: CourseCandidate, ctx: CourseScoreContext): CourseScoreResult {
  const userThemes = expandStyles(ctx.themePrefs ?? []);
  const attractionLane = ATTRACTION_LANES.has(c.lane);

  const parts: Record<string, number> = {
    theme: themeMatch(userThemes, c.axes.theme),
    // moodSim 은 볼거리류에만 의미 있음(현재 남은 유형은 전부 해당, attractionLane 분기는 방어적으로 유지)
    mood: attractionLane ? moodSim(ctx.targetMood, c.moods) : 0.5,
    region: Number(c.item.areacode) === ctx.targetAreaCode ? 1 : 0.5,
    pop: ctx.maxPop > 0 ? ctx.popCount / ctx.maxPop : 0,
    time: 0.5, // Group B(상세) 보정 전 중립 — 기존 B8 패턴과 동일, 상위 N만 추후 보정
    season: seasonMatch(ctx.season, c.axes.season),
  };

  // categoryPrefs 는 별도 가중치 항을 새로 만들지 않고(스펙 6항 유지) theme 항의 하한을 끌어올리는 방식으로 흡수.
  // category 자체가 theme 의 롤업(투영)이라 완전히 별개 신호가 아니기 때문 — 항을 하나 더 두면 이중 반영.
  if (attractionLane && ctx.categoryPrefs?.length) {
    parts.theme = Math.max(parts.theme, categoryMatch(ctx.categoryPrefs, c.category));
  }

  const score =
    COURSE_WEIGHTS.theme * parts.theme +
    COURSE_WEIGHTS.mood * parts.mood +
    COURSE_WEIGHTS.region * parts.region +
    COURSE_WEIGHTS.pop * parts.pop +
    COURSE_WEIGHTS.time * parts.time +
    COURSE_WEIGHTS.season * parts.season;

  return { score, parts, attractionLane };
}
