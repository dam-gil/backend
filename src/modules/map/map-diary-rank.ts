/**
 * MAP-BE-008 — 관련 다이어리 랭킹.
 *
 * 가중치·감쇠를 상수로 분리해 둔 이유는 **아직 신호 3개 중 1개만 실재**하기 때문이다
 * (2026-08-30 실측):
 *   - like : ✅ Trip.likeCount(집계 컬럼, toggleLike 가 트랜잭션으로 원자 갱신)
 *   - save : ❌ 다이어리 저장/북마크 모델이 레포에 아예 없음(SavedPlace 는 "장소 찜"이라 별개)
 *   - view : ❌ Trip 에 조회수 컬럼 없음. BehaviorLog 에 DIARY_IMPRESSION/DIARY_CLICK 액션
 *            "이름"만 있고 이를 기록하는 코드가 0곳이며 운영 behavior_logs 는 0행
 *
 * ⚠️ 그래서 지금은 save·view 가 항상 0이라 점수가 실질 3×likeCount 로 축약되고, 정렬은 사실상
 * "좋아요순 → 최신순"이 된다. 공식·상수·감쇠를 미리 다 넣어둔 건 신호가 붙는 순간 이 파일만 건드려
 * (혹은 아예 안 건드리고 데이터만 채워서) 바로 동작하게 하려는 것.
 *
 * ⚠️ 감쇠(log1p)도 지금은 순위를 못 바꾼다 — 단조 증가 변환이라 신호가 하나뿐이면 순서가 불변이다.
 * 신호가 2개 이상 실재해야 "바이럴 하나가 다른 축을 압도하는 것"을 눌러주는 본래 역할을 한다.
 *
 * 시청 집계(view)를 **누가 붙일지**: 이 트랙(MAP) 소관이 아니다. DIARY_IMPRESSION/DIARY_CLICK
 * 액션 이름은 MAP P1 에서 BEHAVIOR_ACTIONS 에 미리 넣어둔 껍데기이고, 실제 노출·클릭 집계와
 * 그걸 랭킹 신호로 만드는 일은 **search 트랙의 SEARCH-DATA(관심 profile·인기지표·노출이력)** 소관이다
 * (docs/10_BACKEND_GUIDE.md §6-2 참고). MAP 은 그 신호가 생기면 소비만 한다.
 */

export const MAP_DIARY_RANK_WEIGHTS = { save: 5, like: 3, view: 1 } as const;

/** log1p 감쇠 on/off — 신호가 2개 이상 실재하게 되면 쏠림 방지용으로 의미가 생긴다. */
export const MAP_DIARY_RANK_DAMPING = true;

/** 각 신호가 실제로 집계되는지 — 응답에 그대로 실어 "0점인 이유"를 클라이언트가 알 수 있게 한다. */
export type SignalAvailability = 'available' | 'not_collected';
export const MAP_DIARY_SIGNALS: Record<'like' | 'save' | 'view', SignalAvailability> = {
  like: 'available',
  save: 'available', // SavedDiary(북마크) 신설로 실집계 — Trip.saveCount 집계 컬럼을 그대로 읽는다
  view: 'not_collected', // 집계 코드·데이터 모두 없음(위 주석 참고)
};

export interface DiaryRankInput {
  likeCount: number;
  saveCount?: number; // 미집계 → 0
  viewCount?: number; // 미집계 → 0
}

const damp = (n: number) => (MAP_DIARY_RANK_DAMPING ? Math.log1p(Math.max(0, n)) : Math.max(0, n));

/** relevanceScore = 5×저장 + 3×좋아요 + 1×시청 (각 항에 감쇠 옵션 적용). */
export function scoreDiary(input: DiaryRankInput): number {
  const score =
    MAP_DIARY_RANK_WEIGHTS.save * damp(input.saveCount ?? 0) +
    MAP_DIARY_RANK_WEIGHTS.like * damp(input.likeCount) +
    MAP_DIARY_RANK_WEIGHTS.view * damp(input.viewCount ?? 0);
  return Math.round(score * 10000) / 10000;
}

/**
 * 점수 내림차순, 동점이면 최신 게시일 우선. publishedAt 이 없으면(이론상 public+completed 면
 * 항상 있지만 방어) 가장 오래된 것으로 취급해 뒤로 보낸다.
 */
export function compareDiaryRank(
  a: { relevanceScore: number; publishedAt: Date | null },
  b: { relevanceScore: number; publishedAt: Date | null },
): number {
  if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
  return (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0);
}
