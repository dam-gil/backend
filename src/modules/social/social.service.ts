import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BlockFilterService } from '../../common/moderation/block-filter.service';
import { BehaviorLoggerService } from '../../common/behavior/behavior-logger.service';
import { categoryOfCachedPlace } from '../map/map-category.util';
import { DEFAULT_PAGE, paginateLookahead, sliceLookahead, toSkip } from '../../common/pagination/paginate';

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
   * 조회/상호작용 가능한 여행인지 확인.
   * - 내 여행이면 항상 OK
   * - 남의 여행이면 public 이어야 하고, 상호 차단 관계가 없어야 함
   * 아니면 404(존재 노출 방지).
   */
  private async visibleTrip(userId: bigint, tripId: bigint) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip || trip.isDeleted) throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });
    if (trip.userId !== userId) {
      if (trip.visibility !== 'public') {
        throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });
      }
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

  /** 댓글 목록 — 삭제/차단 사용자 제외, 오래된순, 작성자 닉네임 조인 */
  async listComments(userId: bigint, tripId: bigint, page = DEFAULT_PAGE, pageSize = COMMENTS_DEFAULT_PAGE_SIZE) {
    await this.visibleTrip(userId, tripId);
    const blocked = await this.blockFilter.blockedIds(userId);

    const comments = await this.prisma.comment.findMany({
      where: {
        tripId,
        deletedAt: null,
        ...(blocked.length ? { userId: { notIn: blocked } } : {}),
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
    await this.prisma.$transaction([
      this.prisma.comment.update({ where: { id: commentId }, data: { deletedAt: new Date() } }),
      this.prisma.trip.update({ where: { id: comment.tripId }, data: { commentCount: { decrement: 1 } } }),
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
}
