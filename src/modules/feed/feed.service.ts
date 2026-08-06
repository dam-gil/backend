import { Injectable } from '@nestjs/common';
import { Prisma, Trip } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BlockFilterService } from '../../common/moderation/block-filter.service';

@Injectable()
export class FeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blockFilter: BlockFilterService,
  ) {}

  /** 개인 피드 — 내 모든 여행(공개범위 무관, 삭제된 여행 제외), 최근 생성순. */
  async me(userId: bigint, page = 1, limit = 20) {
    const trips = await this.prisma.trip.findMany({
      where: { userId, isDeleted: false },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit + 1,
    });
    return this.paginate(userId, trips, page, limit);
  }

  /**
   * 공개 피드 — visibility=public + 공개시각 있는 여행만, 상호 차단 제외, 최신 공개순.
   * area 지정 시 areaCode 필터.
   */
  async publicFeed(userId: bigint, opts: { page?: number; limit?: number; area?: number }) {
    const page = opts.page ?? 1;
    const limit = opts.limit ?? 20;
    const blocked = await this.blockFilter.blockedIds(userId);

    const where: Prisma.TripWhereInput = {
      visibility: 'public',
      publishedAt: { not: null },
      isDeleted: false,
      ...(opts.area != null ? { areaCode: opts.area } : {}),
      ...(blocked.length ? { userId: { notIn: blocked } } : {}),
    };

    const trips = await this.prisma.trip.findMany({
      where,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit + 1,
    });
    return this.paginate(userId, trips, page, limit);
  }

  /** take=limit+1 로 hasMore 판정 후 작성자 닉네임 + 뷰어 liked 플래그 부착. */
  private async paginate(viewerId: bigint, rows: Trip[], page: number, limit: number) {
    const hasMore = rows.length > limit;
    const trips = hasMore ? rows.slice(0, limit) : rows;

    const authorIds = [...new Set(trips.map((t) => t.userId))];
    const tripIds = trips.map((t) => t.id);

    const [authors, myLikes] = await Promise.all([
      authorIds.length
        ? this.prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, nickname: true } })
        : Promise.resolve([]),
      tripIds.length
        ? this.prisma.like.findMany({ where: { userId: viewerId, tripId: { in: tripIds } }, select: { tripId: true } })
        : Promise.resolve([]),
    ]);
    const nickById = new Map(authors.map((a) => [a.id, a.nickname]));
    const likedSet = new Set(myLikes.map((l) => l.tripId));

    const items = trips.map((t) => ({
      id: t.id,
      userId: t.userId,
      authorNickname: nickById.get(t.userId) ?? null,
      title: t.title,
      areaCode: t.areaCode,
      coverMediaId: t.coverMediaId,
      visibility: t.visibility,
      likeCount: t.likeCount,
      commentCount: t.commentCount,
      liked: likedSet.has(t.id),
      startedAt: t.startedAt,
      endedAt: t.endedAt,
      publishedAt: t.publishedAt,
      createdAt: t.createdAt,
    }));

    return { items, page, limit, hasMore };
  }
}
