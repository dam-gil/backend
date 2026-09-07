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
 */
export const PUBLIC_DIARY_FILTER = {
  status: 'completed',
  visibility: 'public',
  isDeleted: false,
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
