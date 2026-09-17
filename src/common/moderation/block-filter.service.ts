import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * 양방향 차단 제외 공통 필터 (03_PRIVACY_SECURITY §5·§11).
 * 피드/댓글/상세 조회에서 "내가 차단한" + "나를 차단한" 사용자를 함께 제외한다.
 * B7(모더레이션)의 /blocks 가 채우는 Block 테이블을 그대로 소비 — 지금은 비어 있어도 안전.
 *
 * ── 왜 where 조각까지 여기서 만드나 (2026-09-17, 애플 재심사 대응) ──────────────────
 * 예전엔 각 서비스가 `blockedIds()` 만 받아서 `...(blocked.length ? { userId: { notIn: blocked } } : {})`
 * 를 **손으로 스프레드**했고, 그 결과 소비처가 feed/social/map 3곳에만 붙어 **공개목록·검색·좋아요목록·
 * 저장목록 4곳에서 차단이 전혀 안 먹었다**. public-diary.filter.ts 가 겪은 "조건을 손으로 복사하다
 * 일부만 빠뜨린" 사고와 정확히 같은 패턴이라, 조각 생성을 이 클래스 안으로 모은다.
 *
 * ⚠️ 반환이 **스프레드용 객체가 아니라 `AND` 배열**인 이유: 스프레드하면 같은 키를 쓰는 기존 조건을
 * 조용히 덮어쓴다. 실제로 두 곳이 깨진다 —
 *   - `TripsService.listPublic()` 의 `userId: BigInt(query.userId)`(작성자 지정 조회)
 *   - `SearchService.searchUsers()` 의 `id: { notIn: adminIds }`(운영자 검색 제외)
 * `AND` 에 넣으면 키가 겹쳐도 두 조건이 함께 살아남고, 빈 배열(`AND: []`)은 Prisma no-op 이라
 * **비로그인 경로의 생성 SQL 이 도입 전과 완전히 동일**하다(비인증 계약 무회귀).
 */
@Injectable()
export class BlockFilterService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * userId 기준 상호 차단 상대 id 목록(중복 제거).
   *
   * 아래 excludeBlocked*() 들이 내부적으로 쓰지만 public 으로 남겨둔다 — `SocialService.visibleTrip()`
   * 은 where 조각이 아니라 `blocked.includes(trip.userId)` **멤버십 검사**라 성격이 다르다.
   */
  async blockedIds(userId: bigint): Promise<bigint[]> {
    const rows = await this.prisma.block.findMany({
      where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true },
    });
    const ids = new Set<bigint>();
    for (const r of rows) {
      if (r.blockerId !== userId) ids.add(r.blockerId);
      if (r.blockedId !== userId) ids.add(r.blockedId);
    }
    return [...ids];
  }

  /**
   * 조각 계산 **단일 구현** — 아래 공개 메서드들은 Prisma 모델 타입만 다르게 씌운 얇은 파사드다.
   *
   * viewerId 가 없으면(비로그인 뷰어) 차단 개념 자체가 성립하지 않으므로 `[]` — Block 테이블 조회도
   * 하지 않는다(비인증 라우트에 쿼리를 한 방 더 얹지 않기 위해).
   */
  private async blockedAuthorFragment(viewerId?: bigint): Promise<{ userId: { notIn: bigint[] } }[]> {
    if (viewerId == null) return [];
    const blocked = await this.blockedIds(viewerId);
    return blocked.length ? [{ userId: { notIn: blocked } }] : [];
  }

  /**
   * 다이어리(Trip) 목록·상세용 — where 의 `AND` 에 그대로 꽂는다.
   *
   *   where: { ...PUBLISHED_DIARY_FILTER, AND: await blockFilter.excludeBlockedAuthors(viewerId) }
   */
  async excludeBlockedAuthors(viewerId?: bigint): Promise<Prisma.TripWhereInput[]> {
    return this.blockedAuthorFragment(viewerId);
  }

  /**
   * 댓글(Comment) 목록용 — 조각 모양은 Trip 과 같지만 `Comment.userId` 가 nullable 이라
   * Prisma where 타입이 갈린다(TripWhereInput 과 서로 대입 불가). 계산은 위 단일 구현을 공유한다.
   *
   * ⚠️ 알려진 기존 동작(이번 변경과 무관, 무회귀): `userId` 가 NULL 인 댓글은 차단 목록이 비어 있지
   * 않을 때 SQL `NOT IN` 의 3값 논리 때문에 함께 빠진다. 도입 전 스프레드 버전과 결과가 동일해
   * 여기서는 손대지 않는다.
   */
  async excludeBlockedCommentAuthors(viewerId?: bigint): Promise<Prisma.CommentWhereInput[]> {
    return this.blockedAuthorFragment(viewerId);
  }

  /**
   * 사용자 목록(User) 용 — 축이 `userId` 가 아니라 `id` 라 조각 자체가 다르다.
   * 필드명을 파라미터로 받는 제네릭 버전은 Prisma 의 where 타입 추론을 깨뜨려서 쓰지 않는다.
   * 지금 소비처는 `GET /search/users` 하나 — 차단한 상대가 검색 결과에 뜨면 차단이 뚫린 걸로 보인다.
   */
  async excludeBlockedUsers(viewerId?: bigint): Promise<Prisma.UserWhereInput[]> {
    if (viewerId == null) return [];
    const blocked = await this.blockedIds(viewerId);
    return blocked.length ? [{ id: { notIn: blocked } }] : [];
  }

  /**
   * `$queryRaw` 용 SQL 조각 — 관계를 안 쓰는 이 코드베이스에서 조인 쿼리를 직접 쓰는 곳
   * (`SocialService.listLikedTrips()`)이 Prisma where 를 못 쓰기 때문에 따로 둔다.
   *
   * `column` 은 파라미터가 아니라 식별자라 반드시 호출부에서 `Prisma.sql\`t."userId"\`` 로 넘긴다
   * (값 바인딩으로는 컬럼명을 못 넣는다). 조각이 비면 `Prisma.empty` 라 SQL 에 아무것도 안 붙고,
   * `NOT IN ()` 같은 빈 목록 문법 오류도 구조적으로 안 생긴다.
   */
  async excludeBlockedAuthorsSql(viewerId: bigint | undefined, column: Prisma.Sql): Promise<Prisma.Sql> {
    if (viewerId == null) return Prisma.empty;
    const blocked = await this.blockedIds(viewerId);
    return blocked.length ? Prisma.sql`AND ${column} NOT IN (${Prisma.join(blocked)})` : Prisma.empty;
  }
}
