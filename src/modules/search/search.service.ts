import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { adminUserIdsAsBigInt } from '../../common/auth/admin-ids';
import { Prisma } from '@prisma/client';
import { S3Service } from '../../integrations/s3/s3.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  PUBLIC_MEDIA_CACHE_CONTROL,
  PUBLIC_S3_PRESIGN_TTL_SECONDS,
} from '../media/media.constants';
import { TripsService } from '../trips/trips.service';
import {
  FestivalSearchQueryDto,
  SearchQueryDto,
  UnifiedSearchQueryDto,
} from './dto/search-query.dto';
import {
  RegionFilterChildDto,
  RegionFilterSidoDto,
  RegionSearchItemDto,
} from './dto/search-response.dto';
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE, paginateWithTotal, toSkip } from '../../common/pagination/paginate';
import { PUBLISHED_DIARY_FILTER } from '../../common/trip/public-diary.filter';
import { BlockFilterService } from '../../common/moderation/block-filter.service';
import { mediaVariantKey } from '../media/media-derivative';

const JEJU_SIDO_NAME = '제주특별자치도';

export interface PageResult<T> {
  query: string;
  page: number;
  pageSize: number;
  total: number;
  hasNext: boolean;
  items: T[];
}

function pagination(query: SearchQueryDto) {
  const page = query.page ?? DEFAULT_PAGE;
  const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
  const q = query.q?.trim() ?? '';

  return {
    query: q,
    page,
    pageSize,
    skip: toSkip(page, pageSize),
  };
}

/**
 * 검색 결과 래퍼 — 공통 표준형(paginateWithTotal)에 검색어(query)만 얹는다.
 * 검색은 총건수를 화면에 쓰므로 total 을 항상 내려준다(피드·댓글과 반대).
 */
function pageResult<T>(
  query: string,
  page: number,
  pageSize: number,
  total: number,
  items: T[],
): PageResult<T> {
  return { query, ...paginateWithTotal(items, page, pageSize, total) };
}

@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
    private readonly trips: TripsService,
    private readonly config: ConfigService,
    private readonly blockFilter: BlockFilterService,
  ) {}

  async searchRegions(dto: SearchQueryDto) {
    const { query, page, pageSize, skip } = pagination(dto);
    if (!query) {
      throw new BadRequestException('q는 필수입니다.');
    }

    const canonicalWhere: Prisma.RegionWhereInput = {
      OR: [
        { name: { contains: query, mode: 'insensitive' } },
        {
          aliases: {
            some: {
              alias: { contains: query, mode: 'insensitive' },
            },
          },
        },
      ],
    };

    const [canonicalRegions, emdRegions] = await Promise.all([
      this.prisma.region.findMany({
        where: canonicalWhere,
        select: {
          id: true,
          level: true,
          name: true,
          parent: { select: { name: true } },
        },
      }),
      this.findJejuEmdRegions(query),
    ]);

    const combined = new Map<string, RegionSearchItemDto>();

    for (const region of canonicalRegions) {
      combined.set(`region:${region.id}`, {
        kind: 'region',
        regionId: region.id,
        level: region.level,
        name: region.name,
        sidoName:
          region.level === 'sido'
            ? region.name
            : (region.parent?.name ?? region.name),
      });
    }

    for (const emd of emdRegions) {
      combined.set(`emd:${emd.regionId}:${emd.name}`, emd);
    }

    const allItems = [...combined.values()].sort((left, right) => {
      const byName = left.name.localeCompare(right.name, 'ko-KR');
      if (byName !== 0) return byName;

      const leftKey = `${left.kind}:${left.regionId}:${left.name}`;
      const rightKey = `${right.kind}:${right.regionId}:${right.name}`;
      return leftKey.localeCompare(rightKey);
    });
    const total = allItems.length;

    return pageResult(
      query,
      page,
      pageSize,
      total,
      allItems.slice(skip, skip + pageSize),
    );
  }

  async getRegionFilters() {
    const sidos = await this.prisma.region.findMany({
      where: { level: 'sido' },
      select: {
        id: true,
        name: true,
        children: {
          where: { level: 'sgg' },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true },
        },
      },
      orderBy: [{ id: 'asc' }],
    });

    const items: RegionFilterSidoDto[] = sidos
      .map((sido) => {
        const uniqueChildren = new Map<string, RegionFilterChildDto>();

        for (const child of sido.children) {
          const key = child.name.trim();
          if (!key || uniqueChildren.has(key)) continue;
          uniqueChildren.set(key, {
            id: child.id,
            name: child.name,
          });
        }

        return {
          id: sido.id,
          name: sido.name,
          children: [...uniqueChildren.values()].sort((left, right) => {
            const byName = left.name.localeCompare(right.name, 'ko-KR');
            if (byName !== 0) return byName;
            return left.id.localeCompare(right.id);
          }),
        };
      })
      .sort((left, right) => {
        const leftAreaCode = this.parseAreaCode(left.id);
        const rightAreaCode = this.parseAreaCode(right.id);
        return leftAreaCode - rightAreaCode;
      });

    return { items } satisfies { items: RegionFilterSidoDto[] };
  }

  async searchFestivals(dto: FestivalSearchQueryDto) {
    const { query, page, pageSize, skip } = pagination(dto);
    const hasQuery = query.length > 0;
    const hasRegion = typeof dto.regionId === 'string' && dto.regionId.trim().length > 0;

    if (!hasQuery && !hasRegion) {
      throw new BadRequestException('q 또는 regionId 중 최소 하나는 필수입니다.');
    }

    const where: Prisma.FestivalWhereInput = {
      isSearchable: true,
      ...(hasQuery
        ? {
            OR: [
              { name: { contains: query, mode: 'insensitive' } },
              { address: { contains: query, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(hasRegion ? { regionId: dto.regionId!.trim() } : {}),
      ...(dto.emdName ? { emdName: dto.emdName } : {}),
    };

    const [total, festivals] = await this.prisma.$transaction([
      this.prisma.festival.count({ where }),
      this.prisma.festival.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take: pageSize,
        select: {
          id: true,
          externalId: true,
          name: true,
          address: true,
          regionId: true,
          emdName: true,
          riName: true,
          lat: true,
          lng: true,
          eventStartDate: true,
          eventEndDate: true,
          firstImage: true,
          region: {
            select: {
              level: true,
              name: true,
              parent: { select: { name: true } },
            },
          },
        },
      }),
    ]);

    const items = festivals.map((festival) => ({
      id: festival.id,
      externalId: festival.externalId,
      name: festival.name,
      address: festival.address,
      regionId: festival.regionId,
      regionName: festival.region?.name ?? null,
      sidoName:
        festival.region?.level === 'sido'
          ? festival.region.name
          : (festival.region?.parent?.name ?? null),
      emdName: festival.emdName,
      riName: festival.riName,
      lat: festival.lat,
      lng: festival.lng,
      eventStartDate: festival.eventStartDate,
      eventEndDate: festival.eventEndDate,
      // DB 컬럼은 firstImage(TourAPI 필드명 계승), 응답은 imageUrl 로 내보낸다.
      // 종료된 축제는 주간 sync 응답에 안 잡혀 null 로 남는다 — 프론트는 null 폴백 필요.
      imageUrl: festival.firstImage,
    }));

    return pageResult(query, page, pageSize, total, items);
  }

  /**
   * viewerId 는 OptionalJwtAuthGuard 가 채워주는 선택적 뷰어(2026-09-17 차단 커버리지).
   * 로그인 상태면 상호 차단한 상대가 검색 결과에 안 뜬다 — 차단했는데 검색에 그대로 나오면
   * 사용자 입장에선 차단이 안 먹은 것으로 보인다.
   *
   * ⚠️ 차단 조건을 `id` 키로 스프레드하면 아래 운영자 제외(`id: { notIn: adminIds }`)를 덮어써서
   * **운영자 계정이 검색에 다시 노출된다.** 그래서 `AND` 로 넣는다(둘 다 살아남음).
   */
  async searchUsers(dto: SearchQueryDto, viewerId?: bigint) {
    const { query, page, pageSize, skip } = pagination(dto);
    if (!query) {
      throw new BadRequestException('q는 필수입니다.');
    }

    // 운영자 계정은 지우지 않고 검색에서만 뺀다 — 테스트 계정(isTest)과는 성격이 달라 축을 분리한다.
    const adminIds = adminUserIdsAsBigInt(this.config);

    const where: Prisma.UserWhereInput = {
      nickname: { contains: query, mode: 'insensitive' },
      status: 'active',
      deletedAt: null,
      // 배포 스모크·검증 스크립트가 만든 계정 제외(계정 자체는 살아 있고 다른 기능은 그대로 동작).
      isTest: false,
      ...(adminIds.length ? { id: { notIn: adminIds } } : {}),
      AND: await this.blockFilter.excludeBlockedUsers(viewerId),
    };

    const [total, users] = await this.prisma.$transaction([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        orderBy: [{ nickname: 'asc' }, { id: 'asc' }],
        skip,
        take: pageSize,
        select: {
          id: true,
          nickname: true,
          bio: true,
        },
      }),
    ]);

    const items = users.map((user) => ({
      id: user.id.toString(),
      nickname: user.nickname,
      bio: user.bio,
    }));

    return pageResult(query, page, pageSize, total, items);
  }

  /** viewerId — 위 searchUsers 와 동일(선택적 뷰어, 로그인 시 상호 차단 작성자 제외). */
  async searchDiaries(dto: SearchQueryDto, viewerId?: bigint) {
    const { query, page, pageSize, skip } = pagination(dto);
    const hasQuery = query.length > 0;
    const hasRegion = typeof dto.regionId === 'string' && dto.regionId.trim().length > 0;

    if (!hasQuery && !hasRegion) {
      throw new BadRequestException('q 또는 regionId 중 최소 하나는 필수입니다.');
    }

    const where: Prisma.TripWhereInput = {
      ...(hasQuery ? { title: { contains: query, mode: 'insensitive' } } : {}),
      ...(hasRegion ? { regions: { some: { regionId: dto.regionId!.trim() } } } : {}),
      // 공개·완성 판정은 단일 소스에서(예전엔 status 를 빠뜨려 임시저장 다이어리가 검색에 노출됐다)
      ...PUBLISHED_DIARY_FILTER,
      AND: await this.blockFilter.excludeBlockedAuthors(viewerId),
    };

    const [total, trips] = await this.prisma.$transaction([
      this.prisma.trip.count({ where }),
      this.prisma.trip.findMany({
        where,
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
        skip,
        take: pageSize,
        select: {
          id: true,
          title: true,
          userId: true,
          coverMediaId: true,
          likeCount: true,
          commentCount: true,
          publishedAt: true,
        },
      }),
    ]);

    const tripIds = trips.map((trip) => trip.id);
    const userIds = [
      ...new Map(
        trips.map((trip) => [trip.userId.toString(), trip.userId]),
      ).values(),
    ];
    const coverMediaIds = [
      ...new Map(
        trips
          .filter(
            (trip): trip is typeof trip & { coverMediaId: bigint } =>
              trip.coverMediaId !== null,
          )
          .map((trip) => [
            trip.coverMediaId.toString(),
            trip.coverMediaId,
          ]),
      ).values(),
    ];

    const [authors, tripRegions, coverMedia] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, nickname: true },
      }),
      this.prisma.tripRegion.findMany({
        where: { tripId: { in: tripIds } },
        orderBy: [{ tripId: 'asc' }, { regionId: 'asc' }],
        select: { tripId: true, regionId: true },
      }),
      this.prisma.media.findMany({
        where: {
          id: { in: coverMediaIds },
          status: 'ready',
        },
        // mime 은 응답에 안 나간다 — 사진/영상 분기용 내부 컬럼.
        select: { id: true, storageKey: true, mime: true },
      }),
    ]);

    const authorNicknameById = new Map(
      authors.map((author) => [author.id.toString(), author.nickname]),
    );
    const regionIdsByTripId = new Map<string, string[]>();

    for (const tripRegion of tripRegions) {
      const tripId = tripRegion.tripId.toString();
      const regionIds = regionIdsByTripId.get(tripId) ?? [];
      regionIds.push(tripRegion.regionId);
      regionIdsByTripId.set(tripId, regionIds);
    }

    const coverUrlById = new Map(
      await Promise.all(
        coverMedia.map(
          async (media) =>
            [
              media.id.toString(),
              // 검색 결과 카드도 list(480px).
              await this.s3.presignGet(
                mediaVariantKey(media.storageKey, media.mime, 'list'),
                PUBLIC_S3_PRESIGN_TTL_SECONDS,
                PUBLIC_MEDIA_CACHE_CONTROL,
              ),
            ] as const,
        ),
      ),
    );

    const items = trips.map((trip) => {
      const tripId = trip.id.toString();
      const coverMediaId = trip.coverMediaId?.toString();

      return {
        id: tripId,
        title: trip.title!,
        authorId: trip.userId.toString(),
        authorNickname:
          authorNicknameById.get(trip.userId.toString()) ?? null,
        coverUrl: coverMediaId
          ? (coverUrlById.get(coverMediaId) ?? null)
          : null,
        likeCount: trip.likeCount,
        commentCount: trip.commentCount,
        publishedAt: trip.publishedAt!,
        regionIds: regionIdsByTripId.get(tripId) ?? [],
      };
    });

    return pageResult(query, page, pageSize, total, items);
  }

  /**
   * viewerId 를 받아 하위 분기(searchUsers·searchDiaries·trips.listPublic)로 그대로 내려꽂는다
   * — unified 는 자체 쿼리가 없어서 내려꽂기만 하면 세 갈래 모두 차단 필터가 적용된다
   * (2026-09-17 차단 커버리지). 응답 계약은 무변경.
   */
  async searchUnified(dto: UnifiedSearchQueryDto, viewerId?: bigint) {
    const q = dto.q.trim();
    if (!q) {
      throw new BadRequestException('q는 필수입니다.');
    }

    const isKorean = /[\uAC00-\uD7A3\u3131-\u318E]/.test(q);
    if (!isKorean) {
      const users = await this.searchUsers({ q, page: 1, pageSize: 10 }, viewerId);
      return {
        query: q,
        mode: 'user' as const,
        users: users.items,
      };
    }

    const [regionsResult, festivalsResult] = await Promise.all([
      this.searchRegions({ q, page: 1, pageSize: 5 }),
      this.searchFestivals({ q, page: 1, pageSize: 10 }),
    ]);

    const topRegionId = regionsResult.items[0]?.regionId;
    let diaries: unknown[] = [];

    if (topRegionId) {
      // listPublic 이 표준 페이지네이션 래퍼를 돌려주게 바뀌었다 — unified 응답의 diaries 는
        // 배열 계약이라 items 만 꺼내 쓴다(이쪽 계약은 무변경).
        diaries = (await this.trips.listPublic({ regionId: topRegionId, page: 1, pageSize: 10 }, viewerId)).items;
    } else {
      const fallback = await this.searchDiaries({ q, page: 1, pageSize: 10 }, viewerId);
      diaries = fallback.items;
    }

    return {
      query: q,
      mode: 'region' as const,
      regions: regionsResult.items,
      festivals: festivalsResult.items,
      diaries,
    };
  }

  private parseAreaCode(regionId: string): number {
    const match = regionId.match(/^sido:(\d+)$/);
    if (!match) return Number.MAX_SAFE_INTEGER;
    return Number.parseInt(match[1], 10);
  }

  private async findJejuEmdRegions(
    query: string,
  ): Promise<RegionSearchItemDto[]> {
    const jeju = await this.prisma.region.findFirst({
      where: {
        level: 'sido',
        name: JEJU_SIDO_NAME,
      },
      select: {
        name: true,
        children: {
          where: {
            level: 'sgg',
          },
          select: { id: true, name: true },
        },
      },
    });

    if (!jeju || jeju.children.length === 0) return [];

    const sggIds = jeju.children.map((sgg) => sgg.id);
    const sggNameById = new Map(
      jeju.children.map((sgg) => [sgg.id, sgg.name]),
    );
    const emdWhere = {
      regionId: { in: sggIds },
      isSearchable: true,
      emdName: {
        contains: query,
        mode: Prisma.QueryMode.insensitive,
        not: '',
      },
    } satisfies Prisma.PlaceWhereInput;

    const [placeEmds, festivalEmds] = await Promise.all([
      this.prisma.place.groupBy({
        by: ['regionId', 'emdName'],
        where: emdWhere,
      }),
      this.prisma.festival.groupBy({
        by: ['regionId', 'emdName'],
        where: emdWhere,
      }),
    ]);
    const emdRegions = new Map<string, RegionSearchItemDto>();

    for (const item of [...placeEmds, ...festivalEmds]) {
      const regionId = item.regionId;
      const emdName = item.emdName?.trim();
      const sggName = regionId ? sggNameById.get(regionId) : undefined;

      if (!regionId || !emdName || !sggName) continue;

      const emdKey = emdName
        .normalize('NFC')
        .toLocaleLowerCase('ko-KR');

      emdRegions.set(`${regionId}:${emdKey}`, {
        kind: 'emd',
        regionId,
        level: 'emd',
        name: emdName,
        sidoName: jeju.name,
        sggName,
        emdName,
      });
    }

    return [...emdRegions.values()];
  }
}
