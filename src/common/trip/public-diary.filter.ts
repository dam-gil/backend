import { Prisma } from '@prisma/client';

/**
 * "공개된 완성 다이어리" 판정 — **단일 소스**.
 *
 * 왜 상수로 모으나: 같은 조건이 5곳(map·search·trips×2·feed)에 손으로 복사돼 있었고, 그중 4곳이
 * `status` 를 빠뜨려 **미완성(임시저장) 다이어리가 공개 목록·검색·피드로 새어나갔다**
 * (2026-09-07 실측). 조건이 흩어져 있으면 새 소비처가 생길 때마다 같은 사고가 반복된다.
 *
 * ⚠️ status 를 반드시 봐야 하는 이유: `TripsService.create()` 가 "공개로 시작"하면 생성 시점에
 * `visibility='public'` + `publishedAt=now()` 를 박는데 **status 는 기본값 `recording` 그대로**다.
 * 그래서 `publishedAt` 이 있다고 완성된 게 아니다 — 완료 판정은 오직 `status='completed'` 다.
 *
 * 새 공개 조회 경로를 만들 때는 이 상수를 스프레드해서 쓸 것(조건을 손으로 다시 적지 말 것).
 *
 * ⚠️ **이 상수를 못 쓰는 우회 경로가 2곳 있다** — 조건을 바꿀 때 여기도 같이 고칠 것:
 *   1. `SocialService.listLikedTrips()` — Like·Trip 에 @relation 이 없어 $queryRaw 조인이라
 *      네 조건을 SQL 로 손수 옮겨 적었다(hiddenAt 포함).
 *   2. `MediaService.resolveTripForMedia()` — Trip 전체가 아니라 판정에 필요한 컬럼만 select 하므로
 *      `select` 목록과 검사식 양쪽에 hiddenAt 이 들어가야 한다.
 * (`SocialService.visibleTrip()` 은 2026-09-17 에 이 상수로 수렴시켜 우회 목록에서 빠졌다 —
 *  그 전까지 `status` 를 안 봐서 미완성 다이어리에 좋아요·댓글이 달리고 있었다.)
 */
export const PUBLIC_DIARY_FILTER = {
  status: 'completed',
  visibility: 'public',
  isDeleted: false,
  // ④ 운영자 숨김(2026-09-17). isDeleted(작성자 삭제)와 축이 달라 조건을 따로 둔다 — 여기 한 줄이
  // PUBLIC_DIARY_FILTER 를 쓰는 7개 경로에 자동으로 퍼진다. 상수를 안 쓰는 우회 3곳은 아래 주석 참고.
  hiddenAt: null,
} as const satisfies Prisma.TripWhereInput;

/**
 * 비인증 공개 응답용 — 위 조건 + `publishedAt` 존재까지 요구한다.
 *
 * 게시 시각이 없는 다이어리는 "공개된 적 없는" 것으로 본다. status 만으로도 미완성은 걸러지지만,
 * 비인증으로 나가는 목록·상세는 한 겹 더 좁혀 둔다(공개 계약 정합).
 */
export const PUBLISHED_DIARY_FILTER = {
  ...PUBLIC_DIARY_FILTER,
  publishedAt: { not: null },
} as const satisfies Prisma.TripWhereInput;
