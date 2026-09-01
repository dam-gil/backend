/**
 * 목록 응답 페이지네이션 공통 유틸 — 트랙마다 제각각이던 형태를 한 곳으로 모은다.
 *
 * 표준형: `{ items, page, pageSize, hasNext, total? }`
 *
 * ⚠️ **total 은 선택이다.** 무한스크롤 목록(피드·댓글)은 화면에 총개수를 안 쓰는데 그걸 위해
 * 매 요청 count() 를 도는 건 순수 낭비다. 그래서 두 가지 조립 방식을 둔다:
 *   - paginateWithTotal : total 을 이미 알거나(메모리 정렬) 번호 페이징·"N개" 표시에 필요한 목록
 *   - paginateLookahead : `take: pageSize + 1` 로 한 건 더 읽어 hasNext 만 판정(count 쿼리 없음)
 *
 * 프론트가 항상 의존할 수 있는 건 items·page·pageSize·hasNext 넷이다. total 은 있으면 쓴다.
 */

export const DEFAULT_PAGE = 1;
export const DEFAULT_PAGE_SIZE = 20;

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  hasNext: boolean;
  /** 있을 때만 신뢰할 것 — 무한스크롤 목록은 count 비용 때문에 의도적으로 생략한다. */
  total?: number;
}

/**
 * page(1-base) → Prisma skip(0-base). 표준 진입점이 여기 하나뿐이라 off-by-one 이 한 곳에만 산다.
 * page 는 DTO 에서 @Min(1) 로 걸러지지만, 방어적으로 1 미만은 1로 취급한다.
 */
export function toSkip(page: number, pageSize: number): number {
  return (Math.max(1, page) - 1) * pageSize;
}

/** total 을 아는 목록. hasNext 는 total 기준으로 정확히 계산한다. */
export function paginateWithTotal<T>(items: T[], page: number, pageSize: number, total: number): Paginated<T> & { total: number } {
  return { items, page, pageSize, hasNext: page * pageSize < total, total };
}

/**
 * `take: pageSize + 1` 로 조회한 rows 를 받아 잘라내고 hasNext 를 판정한다(count 쿼리 없음).
 * rows 를 자른 뒤 후처리(닉네임 부착 등)를 하도록 items 변환 함수를 받는다 — 잘라내기 전에
 * 후처리하면 버릴 1건까지 쓸데없이 가공하게 된다.
 */
export function sliceLookahead<T>(rows: T[], pageSize: number): { rows: T[]; hasNext: boolean } {
  const hasNext = rows.length > pageSize;
  return { rows: hasNext ? rows.slice(0, pageSize) : rows, hasNext };
}

/** sliceLookahead 로 이미 자른 items 를 표준형으로 감싼다(total 없음). */
export function paginateLookahead<T>(items: T[], page: number, pageSize: number, hasNext: boolean): Paginated<T> {
  return { items, page, pageSize, hasNext };
}
