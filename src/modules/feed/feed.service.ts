import { Injectable } from '@nestjs/common';
import { Prisma, Trip } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { BlockFilterService } from '../../common/moderation/block-filter.service';
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE, paginateLookahead, sliceLookahead, toSkip } from '../../common/pagination/paginate';
import { PUBLISHED_DIARY_FILTER } from '../../common/trip/public-diary.filter';
import { mediaDerivativeKey, mediaVariantKey } from '../media/media-derivative';
import { PUBLIC_MEDIA_CACHE_CONTROL, PUBLIC_S3_PRESIGN_TTL_SECONDS } from '../media/media.constants';
import { S3Service } from '../../integrations/s3/s3.service';

@Injectable()
export class FeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blockFilter: BlockFilterService,
    private readonly s3: S3Service,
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

    const where: Prisma.TripWhereInput = {
      ...PUBLISHED_DIARY_FILTER,
      ...(opts.area != null ? { areaCode: opts.area } : {}),
      // 차단 제외는 BlockFilterService 단일 소스에서(조건을 손으로 스프레드하지 않는다 — 소비처마다
      // 복사하다 4곳이 통째로 빠졌던 게 2026-09-17 픽스의 발단이다). 동작은 종전과 동일.
      AND: await this.blockFilter.excludeBlockedAuthors(userId),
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

    // 표지 URL 을 목록 응답에 직접 실어 보낸다(A안) — 예전엔 coverMediaId(raw id)만 줘서 프론트가
    // 카드마다 /public/trips/{id} 를 한 번씩 더 불러 URL 을 얻었다(N+1 왕복). 여기서 배치로 한 번에
    // presign 하면 그 왕복이 통째로 사라진다.
    const coverIds = [
      ...new Set(
        trips
          .flatMap((t) => [t.coverMediaId, t.renderedCoverMediaId])
          .filter((v): v is bigint => v != null),
      ),
    ];
    const [authors, myLikes] = await Promise.all([
      authorIds.length
        ? this.prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, nickname: true } })
        : Promise.resolve([]),
      tripIds.length
        ? this.prisma.like.findMany({ where: { userId: viewerId, tripId: { in: tripIds } }, select: { tripId: true } })
        : Promise.resolve([]),
    ]);
    const coverMedia = coverIds.length
      ? await this.prisma.media.findMany({
          where: { id: { in: coverIds }, status: 'ready' },
          // mime 은 응답에 안 나간다 — 사진/영상 분기용 내부 컬럼.
          select: { id: true, storageKey: true, mime: true },
        })
      : [];
    // presign 은 로컬 서명 계산이라 네트워크가 없다 — 건수만큼 돌려도 왕복이 늘지 않는다.
    const coverUrlById = new Map<string, string>();
    const renderedUrlById = new Map<string, string>();
    await Promise.all(
      coverMedia.map(async (m) => {
        const id = m.id.toString();
        // 피드 카드도 list(480px) — 원본(평균 1.4MB)을 카드마다 내려주면 스크롤이 그대로 느려진다.
        coverUrlById.set(
          id,
          await this.s3.presignGet(mediaVariantKey(m.storageKey, m.mime, 'list'), PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL),
        );
        // 피드 카드 썸네일은 list(480px) — 원본은 1~2.5MB 라 목록에 쓰면 안 된다.
        renderedUrlById.set(
          id,
          await this.s3.presignGet(mediaDerivativeKey(m.storageKey, 'list'), PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL),
        );
      }),
    );

    const nickById = new Map(authors.map((a) => [a.id, a.nickname]));
    const likedSet = new Set(myLikes.map((l) => l.tripId));

    const items = trips.map((t) => ({
      id: t.id,
      userId: t.userId,
      authorNickname: nickById.get(t.userId) ?? null,
      title: t.title,
      areaCode: t.areaCode,
      coverMediaId: t.coverMediaId, // 기존 계약 유지(프론트 사용처 확인 전까지 그대로 둔다)
      coverUrl: t.coverMediaId != null ? (coverUrlById.get(t.coverMediaId.toString()) ?? null) : null,
      renderedCoverUrl:
        t.renderedCoverMediaId != null ? (renderedUrlById.get(t.renderedCoverMediaId.toString()) ?? null) : null,
      visibility: t.visibility,
      // ④ 운영자 숨김(2026-09-17) — 본인 피드(/feed/me)에서 "관리자 숨김" 배지를 달 수 있게 내려준다.
      // 모더레이션 의도는 "공개에서 제거"지 "본인 콘텐츠 소멸"이 아니라, 목록에서 빼지 않고 상태만 알린다.
      // 공개 피드(/feed/public)는 숨김이 이미 필터링돼 항상 null 이다.
      hiddenAt: t.hiddenAt,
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
