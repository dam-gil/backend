import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BlockFilterService } from '../../common/moderation/block-filter.service';
import { BehaviorLoggerService } from '../../common/behavior/behavior-logger.service';
import { categoryOfCachedPlace } from '../map/map-category.util';
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE, paginateLookahead, sliceLookahead, toSkip } from '../../common/pagination/paginate';
import { PUBLIC_DIARY_FILTER } from '../../common/trip/public-diary.filter';

/** 댓글 목록 기본 페이지 크기 — 기존 동작 유지(표준화 대상은 필드명이지 기본값이 아니다). */
const COMMENTS_DEFAULT_PAGE_SIZE = 30;

@Injectable()
export class SocialService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blockFilter: BlockFilterService,
    private readonly behavior: BehaviorLoggerService,
  ) {}

  /**
   * 조회/상호작용 가능한 여행인지 확인(좋아요·댓글 작성·댓글 목록의 공통 게이트).
   * - 내 여행이면 항상 OK(초안·비공개여도 본인은 본다)
   * - 남의 여행이면 **PUBLIC_DIARY_FILTER 를 통과**해야 하고, 상호 차단 관계가 없어야 함
   * 아니면 404(존재 노출 방지).
   *
   * ⚠️ 2026-09-17 — 예전엔 공개 판정을 여기서 손으로 적었고(`isDeleted` + `visibility` 만),
   * 그래서 두 가지가 샜다:
   *   1. `status` 미검사 — **미완성(임시저장) 다이어리에 좋아요·댓글이 달렸다.** 2026-09-07 의
   *      "미완성 누출" 사고 때 공개 조회 5곳 중 4곳만 고쳐졌고 여기가 남은 한 곳이었다.
   *   2. `hiddenAt` 미검사 — 운영자가 숨겨도 좋아요·댓글 작성·댓글 목록이 계속 동작했다.
   * 이제 PUBLIC_DIARY_FILTER 단일 소스로 수렴시켜 둘 다 닫는다 — 조건이 늘어도 여기는 자동이다.
   *
   * 소유자 분기를 따로 두는 이유: 상수는 "남에게 공개되는가" 판정이라 본인에게 그대로 적용하면
   * 자기 초안을 자기가 못 보게 된다.
   */
  private async visibleTrip(userId: bigint, tripId: bigint) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip || trip.isDeleted) throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });
    if (trip.userId !== userId) {
      // 공개 판정은 단일 소스로 — 조건을 손으로 다시 적지 않는다(위 주석의 사고 이력 참고).
      const visible = await this.prisma.trip.findFirst({
        where: { id: tripId, ...PUBLIC_DIARY_FILTER },
        select: { id: true },
      });
      if (!visible) throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });

      const blocked = await this.blockFilter.blockedIds(userId);
      if (blocked.includes(trip.userId)) {
        throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });
      }
    }
    return trip;
  }

  // ── 좋아요 ────────────────────────────────────────────
  /** 좋아요 토글 — 켜져 있으면 취소, 없으면 추가. Trip.likeCount 원자 갱신. */
  async toggleLike(userId: bigint, tripId: bigint) {
    await this.visibleTrip(userId, tripId);
    const existing = await this.prisma.like.findUnique({
      where: { userId_tripId: { userId, tripId } },
    });

    if (existing) {
      await this.prisma.$transaction([
        this.prisma.like.delete({ where: { userId_tripId: { userId, tripId } } }),
        this.prisma.trip.update({ where: { id: tripId }, data: { likeCount: { decrement: 1 } } }),
      ]);
    } else {
      await this.prisma.$transaction([
        this.prisma.like.create({ data: { userId, tripId } }),
        this.prisma.trip.update({ where: { id: tripId }, data: { likeCount: { increment: 1 } } }),
      ]);
    }

    const trip = await this.prisma.trip.findUnique({
      where: { id: tripId },
      select: { likeCount: true },
    });
    return { liked: !existing, likeCount: trip?.likeCount ?? 0 };
  }

  // ── 댓글 ──────────────────────────────────────────────
  async addComment(userId: bigint, tripId: bigint, body: string) {
    await this.visibleTrip(userId, tripId);
    const [comment] = await this.prisma.$transaction([
      this.prisma.comment.create({ data: { tripId, userId, body } }),
      this.prisma.trip.update({ where: { id: tripId }, data: { commentCount: { increment: 1 } } }),
    ]);
    const author = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { nickname: true },
    });
    return { ...comment, authorNickname: author?.nickname ?? null };
  }

  /** 댓글 목록 — 삭제/운영자숨김/차단 사용자 제외, 오래된순, 작성자 닉네임 조인 */
  async listComments(userId: bigint, tripId: bigint, page = DEFAULT_PAGE, pageSize = COMMENTS_DEFAULT_PAGE_SIZE) {
    await this.visibleTrip(userId, tripId);

    const comments = await this.prisma.comment.findMany({
      where: {
        tripId,
        deletedAt: null,
        hiddenAt: null, // ④ 운영자 숨김 제외 — 숨길 때 Trip.commentCount 도 함께 내린다(정합)
        // 차단 제외는 BlockFilterService 단일 소스에서(2026-09-17 수렴). 동작은 종전과 동일.
        AND: await this.blockFilter.excludeBlockedCommentAuthors(userId),
      },
      orderBy: { createdAt: 'asc' },
      skip: toSkip(page, pageSize),
      take: pageSize + 1, // 한 건 더 읽어 hasNext 판정 — count 쿼리를 안 돈다
    });

    const { rows: pageItems, hasNext } = sliceLookahead(comments, pageSize);

    const authorIds = [...new Set(pageItems.map((c) => c.userId).filter((v): v is bigint => v != null))];
    const users = authorIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, nickname: true } })
      : [];
    const nickById = new Map(users.map((u) => [u.id, u.nickname]));

    return paginateLookahead(
      pageItems.map((c) => ({ ...c, authorNickname: c.userId ? nickById.get(c.userId) ?? null : null })),
      page,
      pageSize,
      hasNext,
    );
  }

  /** 댓글 삭제 — 작성자 본인만. soft delete + commentCount 감소. */
  async deleteComment(userId: bigint, commentId: bigint) {
    const comment = await this.prisma.comment.findUnique({ where: { id: commentId } });
    if (!comment || comment.deletedAt) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: '댓글을 찾을 수 없음' });
    }
    if (comment.userId !== userId) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: '본인 댓글만 삭제할 수 있음' });
    }
    // ④ 이미 운영자가 숨긴 댓글이면 commentCount 는 그때 이미 내려갔다 — 여기서 또 내리면 이중감소로
    // 카운트가 음수 쪽으로 어긋난다. 삭제 표시만 하고 카운트는 건드리지 않는다.
    const alreadyHidden = comment.hiddenAt != null;
    await this.prisma.$transaction([
      this.prisma.comment.update({ where: { id: commentId }, data: { deletedAt: new Date() } }),
      ...(alreadyHidden
        ? []
        : [this.prisma.trip.update({ where: { id: comment.tripId }, data: { commentCount: { decrement: 1 } } })]),
    ]);
    return { deleted: true };
  }

  // ── 장소 찜 ───────────────────────────────────────────
  /** 장소 북마크 — 멱등(이미 있으면 그대로). */
  async savePlace(userId: bigint, contentId: string) {
    await this.prisma.savedPlace.upsert({
      where: { userId_contentId: { userId, contentId } },
      create: { userId, contentId },
      update: {},
    });
    // MAP-BE-014 — best-effort 행동 적재. 응답 계약은 그대로(무회귀), 실패해도 찜은 이미 성공.
    void this.logPlaceBehavior(userId, contentId, 'PLACE_SAVE');
    return { saved: true, contentId };
  }

  /**
   * 찜/해제 행동을 카테고리·지역 축과 함께 남긴다(MAP-BE-014). place_cache 조회가 실패하거나
   * 캐시에 없으면 축 없이 액션만 기록 — 이 조회 때문에 찜 API 가 느려지거나 실패하면 안 되므로
   * 전부 fire-and-forget + 예외 삼킴(BehaviorLoggerService 자체도 throw 안 함).
   */
  private async logPlaceBehavior(userId: bigint, contentId: string, action: 'PLACE_SAVE' | 'PLACE_UNSAVE') {
    let categoryCode: string | null = null;
    let regionId: number | null = null;
    try {
      const cached = await this.prisma.placeCache.findUnique({
        where: { contentId },
        select: { source: true, contentTypeId: true, placeType: true, regionId: true },
      });
      if (cached) {
        categoryCode = categoryOfCachedPlace(cached);
        regionId = cached.regionId;
      }
    } catch {
      /* 축 보강 실패는 무시 — 액션 자체는 아래에서 기록 */
    }
    await this.behavior.log({ userId, action, contentId, categoryCode, regionId });
  }

  /** 내 찜 목록 — place_cache 캐시가 있으면 상세 조인. */
  async listSaves(userId: bigint) {
    const saves = await this.prisma.savedPlace.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    const ids = saves.map((s) => s.contentId);
    const places = ids.length
      ? await this.prisma.placeCache.findMany({
          where: { contentId: { in: ids } },
          select: {
              contentId: true,
              title: true,
              addr1: true,
              firstImage: true,
              lat: true,
              lng: true,
              contentTypeId: true,
              placeType: true,
          },
        })
      : [];
    const placeById = new Map(places.map((p) => [p.contentId, p]));
    return saves.map((s) => ({ ...s, place: placeById.get(s.contentId) ?? null }));
  }

  async unsave(userId: bigint, contentId: string) {
    await this.prisma.savedPlace.deleteMany({ where: { userId, contentId } });
    void this.logPlaceBehavior(userId, contentId, 'PLACE_UNSAVE'); // MAP-BE-014 (best-effort)
    return { deleted: true };
  }

  // ── 다이어리 저장(북마크) — SavedPlace(장소 찜)와 같은 패턴 ──────────────────────
  //
  // 좋아요(Like)와는 다른 개념이다: 좋아요는 "이 다이어리 좋다"는 공개 반응이고, 저장은
  // "나중에 다시 볼 것"이라는 개인 북마크다. MAP-BE-008 랭킹은 저장에 가장 큰 가중치(5)를 준다.

  /**
   * 저장 — 멱등(이미 저장돼 있어도 성공, 중복 행 안 생김).
   * 공개·완성 다이어리만 저장할 수 있다: 초안이나 비공개를 저장해두면 나중에 목록에서 조용히
   * 사라져 사용자가 "저장이 날아갔다"고 느낀다. 애초에 저장 시점에 막는다.
   */
  async saveTrip(userId: bigint, tripId: bigint) {
    const trip = await this.prisma.trip.findFirst({
      where: { id: tripId, ...PUBLIC_DIARY_FILTER },
      select: { id: true },
    });
    // 존재 자체를 숨긴다(404-not-403) — 비공개 다이어리의 id 를 탐색으로 알아내지 못하게(§2-4).
    if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '저장할 수 있는 다이어리를 찾을 수 없음' });

    const existing = await this.prisma.savedDiary.findUnique({ where: { userId_tripId: { userId, tripId } } });
    if (!existing) {
      // 저장 행 + 집계 컬럼을 한 트랜잭션으로(toggleLike 와 동일 원칙) — 카운트가 어긋나지 않게.
      await this.prisma.$transaction([
        this.prisma.savedDiary.create({ data: { userId, tripId } }),
        this.prisma.trip.update({ where: { id: tripId }, data: { saveCount: { increment: 1 } } }),
      ]);
    }
    void this.behavior.fire({ userId, action: 'DIARY_SAVE', contentId: tripId.toString() }); // best-effort(§2-6)
    return { saved: true, tripId: tripId.toString() };
  }

  /** 저장 해제 — 멱등(저장돼 있지 않아도 200). 저장 행이 실제로 있을 때만 카운트를 내린다. */
  async unsaveTrip(userId: bigint, tripId: bigint) {
    const existing = await this.prisma.savedDiary.findUnique({ where: { userId_tripId: { userId, tripId } } });
    if (existing) {
      await this.prisma.$transaction([
        this.prisma.savedDiary.delete({ where: { userId_tripId: { userId, tripId } } }),
        // 방어적으로 0 미만으로 안 내려가게 — 과거 데이터 정합이 깨져 있어도 음수는 만들지 않는다.
        this.prisma.trip.updateMany({ where: { id: tripId, saveCount: { gt: 0 } }, data: { saveCount: { decrement: 1 } } }),
      ]);
    }
    void this.behavior.fire({ userId, action: 'DIARY_UNSAVE', contentId: tripId.toString() });
    return { deleted: true };
  }

  /**
   * 내 저장 다이어리 목록.
   *
   * ⚠️ 저장한 뒤 비공개로 바뀌거나 삭제·미완성으로 회귀한 다이어리는 **빠진다**(PUBLIC_DIARY_FILTER).
   * 저장 레코드는 남겨둔다 — 다시 공개되면 목록에 자연히 돌아온다.
   * §3-2 라 saved_diaries 에 trip 관계가 없어서, tripId 를 모아 두 번째 쿼리로 가져온다(relatedTrips 와 동일).
   */
  async listSavedTrips(userId: bigint, page = DEFAULT_PAGE, pageSize = DEFAULT_PAGE_SIZE) {
    const saved = await this.prisma.savedDiary.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { tripId: true, createdAt: true },
    });
    const savedAtById = new Map(saved.map((s) => [s.tripId.toString(), s.createdAt]));

    const visible = saved.length
      ? await this.prisma.trip.findMany({
          where: {
            id: { in: saved.map((s) => s.tripId) },
            ...PUBLIC_DIARY_FILTER,
            // 저장한 뒤 차단한 작성자의 다이어리도 목록에서 뺀다(2026-09-17 차단 커버리지).
            // 저장 레코드는 안 지운다 — 비공개 전환과 같은 규칙이라, 차단을 풀면 자연히 돌아온다.
            AND: await this.blockFilter.excludeBlockedAuthors(userId),
          },
          select: { id: true, userId: true, title: true, coverMediaId: true, publishedAt: true, likeCount: true, saveCount: true, areaCode: true },
        })
      : [];

    // 정렬 기준은 "저장한 순서"다(다이어리 게시순이 아니라) — 두 번째 쿼리가 순서를 안 지켜주므로 여기서 되돌린다.
    visible.sort((a, b) => (savedAtById.get(b.id.toString())!.getTime() - savedAtById.get(a.id.toString())!.getTime()));

    const total = visible.length;
    const pageRows = visible.slice(toSkip(page, pageSize), toSkip(page, pageSize) + pageSize);

    const authorIds = [...new Set(pageRows.map((t) => t.userId))];
    const authors = authorIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, nickname: true } })
      : [];
    const nickById = new Map(authors.map((a) => [a.id.toString(), a.nickname]));

    const items = pageRows.map((t) => ({
      tripId: t.id.toString(),
      title: t.title,
      authorNickname: nickById.get(t.userId.toString()) ?? null,
      areaCode: t.areaCode,
      publishedAt: t.publishedAt,
      likeCount: t.likeCount,
      saveCount: t.saveCount,
      savedAt: savedAtById.get(t.id.toString()) ?? null,
    }));

    return { items, page, pageSize, hasNext: page * pageSize < total, total };
  }

  /**
   * 내가 좋아요한 다이어리 목록 — 좋아요 누른 시각 최신순.
   *
   * ⚠️ 왜 $queryRaw 인가: Like 는 §3-2 스칼라 FK 정책이라 `trip: {...}` 관계 필터를 쓸 수 없다
   * (Like·Trip 어느 쪽에도 @relation 이 없다). listSavedTrips() 는 그래서 좋아요/저장을 **전량**
   * 메모리로 올린 뒤 잘라내는데, 저장은 건수가 적어 견뎠지만 좋아요는 한 사용자가 수천 건을 누를 수
   * 있어 같은 방식을 물려받으면 안 된다. 관계를 새로 다는 건 FK 제약 마이그레이션 + 정책 변경이라
   * 범위를 넘으므로, 조인과 LIMIT/OFFSET 을 SQL 로 내려 **쿼리 레벨에서 페이지네이션**한다
   * (place-cache.service / map-bbox.source 의 기존 $queryRaw 패턴과 동일).
   *
   * 공개 판정 조건은 PUBLIC_DIARY_FILTER 와 같은 의미를 SQL 로 옮긴 것이다 — 좋아요한 뒤
   * 비공개·삭제·미완성으로 바뀌었거나 **운영자가 숨긴(hiddenAt)** 다이어리는 목록에서 빠지고,
   * 다시 공개되면 자연히 돌아온다(Like 레코드 자체는 건드리지 않는다). 필터를 손으로 옮긴 만큼
   * public-diary.filter.ts 가 바뀌면 여기도 같이 고쳐야 한다(그쪽 주석의 우회 경로 목록 참고).
   * 상호 차단 작성자도 같은 규칙으로 빠진다(아래 blockedSql).
   *
   * where 의 선두가 l."userId" 라 likes 복합 PK(userId, tripId) 인덱스가 그대로 먹는다 — 추가 인덱스 불필요.
   */
  async listLikedTrips(userId: bigint, page = DEFAULT_PAGE, pageSize = DEFAULT_PAGE_SIZE) {
    const skip = toSkip(page, pageSize);

    // 컬럼은 Trip/Like 스키마와 1:1 — $queryRaw 는 타입 검사 밖이라 스키마 변경 시 여기도 확인할 것.
    type LikedTripRow = {
      id: bigint; // trips.id
      userId: bigint; // trips."userId" (작성자)
      title: string | null; // trips.title
      areaCode: number | null; // trips."areaCode"
      publishedAt: Date | null; // trips."publishedAt"
      likeCount: number; // trips."likeCount"
      saveCount: number; // trips."saveCount"
      likedAt: Date; // likes."createdAt" — 정렬 기준
    };

    // 좋아요한 뒤 차단한 작성자의 다이어리를 뺀다(2026-09-17 차단 커버리지). Prisma where 를 못 쓰는
    // 쿼리라 SQL 조각을 받아 끼운다 — 차단이 없으면 Prisma.empty 라 SQL 이 도입 전과 글자 그대로 같다
    // (컬럼명은 값 바인딩이 안 되므로 식별자를 Prisma.sql 로 넘긴다).
    const blockedSql = await this.blockFilter.excludeBlockedAuthorsSql(userId, Prisma.sql`t."userId"`);

    // hasNext 판정을 위해 한 건 더 읽는다(count 쿼리를 따로 돌지 않는다 — feed 와 같은 정책).
    const rows = await this.prisma.$queryRaw<LikedTripRow[]>(Prisma.sql`
      SELECT t."id",
             t."userId",
             t."title",
             t."areaCode",
             t."publishedAt",
             t."likeCount",
             t."saveCount",
             l."createdAt" AS "likedAt"
        FROM "likes" l
        JOIN "trips" t ON t."id" = l."tripId"
       WHERE l."userId" = ${userId}
         AND t."visibility" = 'public'::"Visibility"
         AND t."status" = 'completed'::"TripStatus"
         AND t."isDeleted" = false
         AND t."hiddenAt" IS NULL
         AND t."publishedAt" IS NOT NULL
         ${blockedSql}
       ORDER BY l."createdAt" DESC, t."id" DESC
       LIMIT ${pageSize + 1} OFFSET ${skip}
    `);

    const { rows: pageRows, hasNext } = sliceLookahead(rows, pageSize);

    // 작성자는 관계가 없어 별도 배치 조회(카드당 추가 쿼리 금지 — listSavedTrips 와 동일 패턴).
    const authorIds = [...new Set(pageRows.map((t) => t.userId))];
    const authors = authorIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, nickname: true } })
      : [];
    const nickById = new Map(authors.map((a) => [a.id.toString(), a.nickname]));

    const items = pageRows.map((t) => ({
      tripId: t.id.toString(),
      title: t.title,
      authorNickname: nickById.get(t.userId.toString()) ?? null,
      areaCode: t.areaCode,
      publishedAt: t.publishedAt,
      likeCount: t.likeCount,
      saveCount: t.saveCount,
      likedAt: t.likedAt,
    }));

    // total 은 내지 않는다 — 정확한 총계는 같은 조인의 COUNT(*) 를 매 페이지 더 도는 비용이라,
    // lookahead 로 얻는 hasNext 로 충분하다(feed.service 와 같은 정책).
    return { items, page, pageSize, hasNext };
  }
}
