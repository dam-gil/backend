import { Injectable } from '@nestjs/common';
import { Prisma, Trip } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BlockFilterService } from '../../common/moderation/block-filter.service';
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE, paginateLookahead, sliceLookahead, toSkip } from '../../common/pagination/paginate';
import { PUBLISHED_DIARY_FILTER } from '../../common/trip/public-diary.filter';

@Injectable()
export class FeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blockFilter: BlockFilterService,
  ) {}

  /** 개인 피드 — 내 모든 여행(공개범위 무관, 삭제된 여행 제외), 최근 생성순. */
  async me(userId: bigint, page = DEFAULT_PAGE, pageSize = DEFAULT_PAGE_SIZE) {
    const trips = await this.prisma.trip.findMany({
      where: { userId, isDeleted: false },
      orderBy: { createdAt: 'desc' },
      skip: toSkip(page, pageSize),
      take: pageSize + 1, // 한 건 더 읽어 hasNext 판정 — count 쿼리를 안 돈다
    });
    return this.paginate(userId, trips, page, pageSize);
  }

  /**
   * 공개 피드 — visibility=public + 공개시각 있는 여행만, 상호 차단 제외, 최신 공개순.
   * area 지정 시 areaCode 필터.
   */
  async publicFeed(userId: bigint, opts: { page?: number; pageSize?: number; area?: number }) {
    const page = opts.page ?? DEFAULT_PAGE;
    const pageSize = opts.pageSize ?? DEFAULT_PAGE_SIZE;
    const blocked = await this.blockFilter.blockedIds(userId);

    const where: Prisma.TripWhereInput = {
      ...PUBLISHED_DIARY_FILTER,
      ...(opts.area != null ? { areaCode: opts.area } : {}),
      ...(blocked.length ? { userId: { notIn: blocked } } : {}),
    };

    const trips = await this.prisma.trip.findMany({
      where,
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      skip: toSkip(page, pageSize),
      take: pageSize + 1, // 한 건 더 읽어 hasNext 판정 — count 쿼리를 안 돈다
    });
    return this.paginate(userId, trips, page, pageSize);
  }

  /** take=pageSize+1 로 hasNext 판정 후 작성자 닉네임 + 뷰어 liked 플래그 부착. */
  private async paginate(viewerId: bigint, rows: Trip[], page: number, pageSize: number) {
    const { rows: trips, hasNext } = sliceLookahead(rows, pageSize);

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

    return paginateLookahead(items, page, pageSize, hasNext);
  }
}
