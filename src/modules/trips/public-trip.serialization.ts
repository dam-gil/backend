import { Prisma } from '@prisma/client';

/**
 * 공개(비인증) 여행 응답의 **화이트리스트 직렬화** — 단일 소스.
 *
 * 왜 화이트리스트인가: 예전에는 `{ ...trip }` 로 Prisma row 를 통째로 뱉어서 내부 컬럼이
 * 그대로 새어 나갔다(2026-09-01 감사 실측 — `clientKey`(클라이언트 멱등키!)·`isExcluded`·
 * `isDeleted`·`deletedAt`·`isManuallyEdited`·`confirmedPlaceContentId`). 특히 이걸 블랙리스트
 * 스캐너로 잡으려 했더니 **4개를 놓쳤다** — 빼야 할 것을 나열하는 방식은 원리적으로 못 미덥고,
 * 컬럼이 새로 추가되면 자동으로 다시 샌다.
 * → 그래서 "내보낼 것만" 두 겹으로 명시한다: ① Prisma `select` 로 애초에 안 집어오고
 *   ② `toPublicTrip()` 으로 응답 객체를 명시적으로 조립한다.
 *
 * 새 컬럼을 공개 응답에 넣고 싶으면 **여기 두 곳을 의도적으로 고쳐야** 한다(기본값은 비노출).
 */

export const PUBLIC_TRIP_SELECT = {
  id: true,
  userId: true, // 공개 식별자 — GET /search/users 가 이미 같은 id 를 공개로 내보낸다
  title: true,
  startedAt: true,
  endedAt: true,
  areaCode: true,
  renderedCoverMediaId: true, // 렌더 표지 presign 용 — coverMediaId 와 같이 응답에는 안 넣는다
  coverMediaId: true, // presigned coverUrl 을 만들기 위해 조회만 하고 응답에는 안 넣는다
  publishedAt: true,
  likeCount: true,
  commentCount: true,
  startDate: true,
  endDate: true,
  coverTitleFont: true,
  coverStickerLayout: true,
} satisfies Prisma.TripSelect;

export const PUBLIC_TRIP_ITEM_SELECT = {
  id: true,
  kind: true,
  capturedAt: true,
  lat: true,
  lng: true,
  note: true,
  /**
   * ⚠️ 공개 응답의 "이 기록의 장소" 다. 컬럼은 좌표 자동매칭 값이지만, getPublic() 이 **확정 장소
   * (confirmedPlaceContentId)가 있으면 그 값으로 덮어써서** 내보낸다 — 위치를 확정하면 자동매칭
   * 컬럼은 null 로 남기 때문에, 그대로 내보내면 공개 뷰어에게 장소가 사라진다(2026-09-19 실측).
   *
   * confirmedPlaceContentId 자체를 select 에 넣지 않는 이유: 그건 `clientKey`·`isManuallyEdited`
   * 와 함께 **공개 금지 내부 편집 상태**로 분류돼 있다(verify-public-contract 의 차단 목록).
   * 뷰어에게 필요한 건 "어느 장소인가" 이고, 그건 이 필드 하나 + placeName 으로 충분하다.
   */
  placeContentId: true,
  order: true,
} satisfies Prisma.TripItemSelect;

export type PublicTripRow = Prisma.TripGetPayload<{ select: typeof PUBLIC_TRIP_SELECT }>;

/**
 * 공개 여행 1건을 응답 형태로 조립한다.
 *
 * ⚠️ `startedAt/endedAt` 과 `startDate/endDate` 는 **중복이 아니다**:
 *   - startedAt/endedAt : 기록을 시작·종료한 액션 타임스탬프(자동, 항상 존재)
 *   - startDate/endDate : 사용자가 입력한 여행 "기간"(날짜만, 미입력이면 null)
 * startDate 가 없는 여행도 있어서 startedAt 이 유일한 기간 신호가 되는 경우가 있다 — 둘 다 내보낸다.
 */
export function toPublicTrip(
  row: PublicTripRow,
  coverUrl: string | null,
  authorNickname: string | null,
  renderedCoverUrl: string | null = null,
) {
  return {
    id: row.id.toString(),
    userId: row.userId.toString(),
    authorNickname, // 작성자를 보여주려고 프론트가 매번 추가 호출하지 않도록 같이 실어 보낸다
    title: row.title,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    areaCode: row.areaCode,
    publishedAt: row.publishedAt,
    likeCount: row.likeCount,
    commentCount: row.commentCount,
    startDate: row.startDate,
    endDate: row.endDate,
    coverTitleFont: row.coverTitleFont,
    coverStickerLayout: row.coverStickerLayout,
    coverUrl,
    // 표지 꾸미기 스냅샷(있으면 목록 카드가 합성 없이 바로 그린다). 없으면 null —
    // coverUrl 은 배경 원본 그대로라 오버로드하지 않는다(편집기 이중렌더 방지).
    renderedCoverUrl,
  };
}
