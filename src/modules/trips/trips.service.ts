import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, TripStatus, Visibility } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PlaceCacheService } from '../places/place-cache.service';
import { S3Service } from '../../integrations/s3/s3.service';
import { DailyCourseService } from './daily-course.service';
import { TripRegionService } from './trip-region.service';
import {
  AddTripItemDto,
  ChangeTripStatusDto,
  ConfirmItemLocationDto,
  CreateTripDto,
  ListPublicTripsQueryDto,
  ListTripsQueryDto,
  PublishTripDto,
  SetItemDecorationDto,
  SetTripCoverDto,
  UpdateTripDto,
} from './dto/trip.dto';
import { haversineKm } from '../recommend/course-router';
import { PRIVATE_MEDIA_CACHE_CONTROL, PUBLIC_MEDIA_CACHE_CONTROL, PUBLIC_S3_PRESIGN_TTL_SECONDS, S3_PRESIGN_TTL_SECONDS } from '../media/media.constants';
import { SIDO_SEED } from '../regions/region-seed-data';
import { PUBLIC_TRIP_ITEM_SELECT, PUBLIC_TRIP_SELECT, toPublicTrip } from './public-trip.serialization';
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE, paginateLookahead, paginateWithTotal, sliceLookahead, toSkip } from '../../common/pagination/paginate';
import { PUBLISHED_DIARY_FILTER } from '../../common/trip/public-diary.filter';
import { BlockFilterService } from '../../common/moderation/block-filter.service';
import { mediaDerivativeKey, mediaVariantKey } from '../media/media-derivative';

// MP-BE-003 흡수(P2) — Trip.areaCode(TourAPI 시도 코드) → 시도명. TripRegion/Region(canonical, AI-DATA-001
// 장소·코스추천 태깅용)과는 다른 목적이라 재사용 안 함(대부분 미시딩 상태이기도 함).
const SIDO_NAME_BY_AREA_CODE = new Map(SIDO_SEED.map((s) => [s.areaCode, s.name]));

// TR-BE-002 흡수(P2) — 여행기록 담당 상태머신 그대로: RECORDING→EDITING, EDITING→RECORDING|COMPLETED, COMPLETED→EDITING
const ALLOWED_STATUS_TRANSITIONS: Record<TripStatus, TripStatus[]> = {
  recording: ['editing'],
  editing: ['recording', 'completed'],
  completed: ['editing'],
};

// TR-BE-005 흡수(P4) — 기록 위치 자동매핑은 타이트하게 300m(여행기록 담당 설계값). 코스/탐색(500m/3000m,
// places.service.ts nearby()/recommend.service.ts)과는 완전히 분리된 별도 상수 — 그쪽은 무변경.
const RECORD_LOCATION_MATCH_RADIUS_METERS = 300;

@Injectable()
export class TripsService {
  private readonly logger = new Logger(TripsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly placeCache: PlaceCacheService,
    private readonly dailyCourse: DailyCourseService,
    private readonly s3: S3Service,
    private readonly blockFilter: BlockFilterService,
    private readonly tripRegion: TripRegionService,
  ) {}

  /**
   * 장소 id 목록 → 표시용 이름 맵. 확정/자동매칭 어느 쪽이든 place_cache 에서 같은 규칙으로 읽는다.
   *
   * timeline(소유자)·getPublic(공개) 두 곳이 공유한다 — 규칙을 두 벌로 적으면 한쪽만 고쳐졌을 때
   * "내 화면엔 이름이 있는데 공개엔 없는" 식으로 갈린다(public-diary.filter.ts 의 교훈과 같은 계열).
   * place_cache 에 아직 없는 장소는 맵에 안 담기고, 호출부가 null 로 내보낸다(추측하지 않는다).
   */
  private async placeNameMap(ids: (string | null)[]): Promise<Map<string, string | null>> {
    const unique = [...new Set(ids.filter((v): v is string => v != null && v.length > 0))];
    if (!unique.length) return new Map();
    const rows = await this.prisma.placeCache.findMany({
      where: { contentId: { in: unique } },
      select: { contentId: true, title: true },
    });
    return new Map(rows.map((r) => [r.contentId, r.title]));
  }

  /**
   * item id → 그 기록이 속한 일자·방문순서. 소유자 타임라인과 공개 상세가 공유한다.
   *
   * 코스 행이 없으면 맵에 안 담기고 호출부가 `null` 로 내보낸다. 행이 안 생기는 경우는 둘 —
   * ① 위치 미확정 기록(daily-course.service 의 recompute 가 건너뛴다) ② `startDate` 없는 다이어리
   * (일자 계산 자체가 불가해 recompute 가 스킵). 둘 다 정상 상태라 추측으로 1일차를 박으면 안 된다.
   */
  private async dayCourseMap(
    tripId: bigint,
    itemIds: bigint[],
  ): Promise<Map<bigint, { dayNumber: number; visitOrder: number }>> {
    if (!itemIds.length) return new Map();
    const rows = await this.prisma.tripDailyCourse.findMany({
      where: { tripId, tripItemId: { in: itemIds } },
      select: { tripItemId: true, dayNumber: true, visitOrder: true },
    });
    return new Map(
      rows
        .filter((r): r is typeof r & { tripItemId: bigint } => r.tripItemId != null)
        .map((r) => [r.tripItemId, { dayNumber: r.dayNumber, visitOrder: r.visitOrder }]),
    );
  }

  /**
   * "비인증으로 볼 수 있는 다이어리" 판정식 — 공개 상세와 공개 일자별 코스가 **같은 식을 공유**한다.
   *
   * 조건을 두 곳에 손으로 적으면 한쪽만 고쳐졌을 때 "상세는 404 인데 코스는 200" 같은 구멍이 생긴다
   * (PUBLIC_DIARY_FILTER 사본 5개 중 4개가 status 를 빠뜨렸던 사고와 같은 계열). 차단 필터는
   * 뷰어별이라 매 호출 계산이 필요해 상수가 아니라 메서드다.
   */
  private async publishedTripWhere(tripId: bigint, viewerId?: bigint): Promise<Prisma.TripWhereInput> {
    return {
      id: tripId,
      ...PUBLISHED_DIARY_FILTER,
      AND: await this.blockFilter.excludeBlockedAuthors(viewerId),
    };
  }

  /** 소유권 확인 — 없거나 남의 여행이거나 삭제됐으면 404(존재 노출 방지) */
  private async ownedTrip(userId: bigint, tripId: bigint) {
    const trip = await this.prisma.trip.findFirst({ where: { id: tripId, userId, isDeleted: false } });
    if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });
    return trip;
  }

  /**
   * 여행 Start (공개로 시작하면 publishedAt 세팅 → 공개 피드 노출) + TR-DATA-002 지역 태깅.
   * startDate/endDate는 선택 — 안 주면 일자별 코스(TR-BE-012)만 계산 안 됨(다른 CRUD는 그대로 동작).
   */
  async create(userId: bigint, dto: CreateTripDto) {
    const publishAt = dto.visibility === 'public' ? new Date() : undefined;
    const trip = await this.prisma.trip.create({
      data: {
        userId,
        title: dto.title,
        ...(dto.visibility ? { visibility: dto.visibility } : {}),
        ...(publishAt ? { publishedAt: publishAt } : {}),
        ...(dto.startDate ? { startDate: new Date(dto.startDate) } : {}),
        ...(dto.endDate ? { endDate: new Date(dto.endDate) } : {}),
      },
    });

    let regionIds: string[] = [];
    if (dto.regionIds?.length) {
      // 존재하지 않는 regionId는 조용히 무시(canonical Region 시드 전엔 사실상 비활성 — 알고 진행하기로 함)
      const validRegions = await this.prisma.region.findMany({
        where: { id: { in: dto.regionIds } },
        select: { id: true },
      });
      regionIds = validRegions.map((r) => r.id);
      if (regionIds.length) {
        await this.prisma.tripRegion.createMany({
          data: regionIds.map((regionId) => ({ tripId: trip.id, regionId })),
          skipDuplicates: true,
        });
      }
    }

    return { ...trip, regionIds };
  }

  /** TR-BE-002: 상태 전이(RECORDING↔EDITING→COMPLETED) */
  async changeStatus(userId: bigint, tripId: bigint, dto: ChangeTripStatusDto) {
    const trip = await this.ownedTrip(userId, tripId);
    if (!ALLOWED_STATUS_TRANSITIONS[trip.status].includes(dto.status)) {
      throw new ConflictException({
        code: 'INVALID_STATUS_TRANSITION',
        message: `${trip.status} 상태에서 ${dto.status}(으)로 변경할 수 없습니다.`,
      });
    }
    return this.prisma.trip.update({ where: { id: tripId }, data: { status: dto.status } });
  }

  /**
   * MP-BE-013/014 흡수(P2) — 원자적 게시. PUT visibility + PATCH status 2번 호출로 나뉘어 있던 걸
   * 하나로 합치고(호출 사이 크래시로 반쪽 상태가 남는 준-버그 제거), 게시 전 참조 미디어 정합성(013)을
   * 검증해 실패하면 이 시점까지 쓰기가 전혀 없어 자연히 무변경 — $transaction 은 방어적 원자성 보장용.
   * 검증 대상 media_id: coverMediaId(있으면) · TripItem에 연결된 media(있으면) ·
   * DiaryEditorState.editorState의 IMAGE 객체가 참조하는 mediaId(있으면, 본인 소유인지도 확인).
   * 기록/꾸미기가 media 없이 텍스트만 있어도(§ 필수조건 아님) 통과 — 참조된 것만 ready 확인.
   */
  async publish(userId: bigint, tripId: bigint, dto: PublishTripDto) {
    const trip = await this.ownedTrip(userId, tripId);
    // ④ 운영자 숨김(2026-09-17) — 숨겨진 다이어리는 작성자가 재게시로 되살릴 수 없다. 안 막으면
    // hide 직후 publish 한 번으로 공개가 복구돼 모더레이션이 통째로 무력해진다(unhide 는 운영자만).
    // 편집 자체는 계속 허용한다 — hiddenAt 은 보존되므로 고쳐 둔 내용은 unhide 시점에 반영된다.
    if (trip.hiddenAt != null) {
      throw new ConflictException({
        code: 'CONTENT_HIDDEN',
        message: '운영자가 숨긴 다이어리는 게시할 수 없습니다. 문의하기로 이의를 접수해주세요.',
      });
    }
    if (!ALLOWED_STATUS_TRANSITIONS[trip.status].includes('completed')) {
      throw new ConflictException({
        code: 'INVALID_STATUS_TRANSITION',
        message: `${trip.status} 상태에서 completed(으)로 변경할 수 없습니다.`,
      });
    }

    const published = await this.prisma.$transaction(async (tx) => {
      const issues: { type: string; mediaId: string; context: string }[] = [];

      if (trip.coverMediaId != null) {
        const cover = await tx.media.findUnique({ where: { id: trip.coverMediaId }, select: { status: true } });
        if (!cover || cover.status !== 'ready') {
          issues.push({ type: 'MEDIA_NOT_READY', mediaId: trip.coverMediaId.toString(), context: 'cover' });
        }
      }

      // 렌더 표지도 게시 전 참조 무결성 대상 — 목록 썸네일로 바로 나가는 이미지라 ready 여야 한다.
      if (trip.renderedCoverMediaId != null) {
        const rendered = await tx.media.findUnique({ where: { id: trip.renderedCoverMediaId }, select: { status: true } });
        if (!rendered || rendered.status !== 'ready') {
          issues.push({ type: 'MEDIA_NOT_READY', mediaId: trip.renderedCoverMediaId.toString(), context: 'renderedCover' });
        }
      }

      const items = await tx.tripItem.findMany({ where: { tripId, isExcluded: false }, select: { id: true } });
      const itemIds = items.map((i) => i.id);
      if (itemIds.length) {
        const itemMedia = await tx.media.findMany({ where: { tripItemId: { in: itemIds } }, select: { id: true, status: true } });
        for (const m of itemMedia) {
          if (m.status !== 'ready') issues.push({ type: 'MEDIA_NOT_READY', mediaId: m.id.toString(), context: 'item' });
        }
      }

      const editorStates = await tx.diaryEditorState.findMany({ where: { tripId }, select: { editorState: true } });
      const referencedMediaIds = new Set<string>();
      for (const es of editorStates) {
        const objects = (es.editorState as { objects?: { objectType?: string; mediaId?: string }[] } | null)?.objects ?? [];
        for (const obj of objects) {
          if (obj?.objectType === 'IMAGE' && obj?.mediaId) referencedMediaIds.add(String(obj.mediaId));
        }
      }
      if (referencedMediaIds.size) {
        const refMedia = await tx.media.findMany({
          where: { id: { in: [...referencedMediaIds].map((id) => BigInt(id)) } },
          select: { id: true, ownerId: true, status: true },
        });
        for (const idStr of referencedMediaIds) {
          const m = refMedia.find((x) => x.id.toString() === idStr);
          if (!m) issues.push({ type: 'MEDIA_NOT_FOUND', mediaId: idStr, context: 'editorState' });
          else if (m.ownerId !== userId) issues.push({ type: 'MEDIA_NOT_OWNED', mediaId: idStr, context: 'editorState' });
          else if (m.status !== 'ready') issues.push({ type: 'MEDIA_NOT_READY', mediaId: idStr, context: 'editorState' });
        }
      }

      if (issues.length) {
        throw new ConflictException({ code: 'PUBLISH_VALIDATION_FAILED', message: '게시 전 검증 실패', detail: { issues } });
      }

      return tx.trip.update({
        where: { id: tripId },
        data: {
          status: 'completed',
          visibility: dto.visibility,
          publishedAt: dto.visibility === 'public' ? new Date() : null, // 기존 update() 의 public/private 관례 그대로
        },
      });
    });

    // 지역 태깅 안전망 — 위치 확정(confirmItemLocation)을 한 번도 안 거치고 **자동매칭만** 된 기록도
    // 게시 시점에 지역이 붙게 한다. 게시 트랜잭션 **밖**에서 도는 건 의도적이다: 지역 태깅이 실패해도
    // 게시를 되돌릴 이유가 없고(검색 노출만 늦어진다), 게시 트랜잭션을 짧게 유지하는 편이 낫다.
    await this.tripRegion.recompute(tripId);

    return published;
  }

  /** 여행 END */
  /**
   * MP-BE-004 흡수(P3) — 여행종료 → 편집(DRAFT=editing) 전이. recording일 때만 editing으로 전이하고
   * (멱등 — 이미 editing/completed면 status 그대로, endedAt만 갱신), visibility는 절대 안 건드림
   * (Trip.visibility @default(private)가 이미 기본 비공개를 보장 — public 전환은 오직 P2 publish()로만).
   */
  async end(userId: bigint, tripId: bigint) {
    const trip = await this.ownedTrip(userId, tripId);
    return this.prisma.trip.update({
      where: { id: tripId },
      data: { endedAt: new Date(), ...(trip.status === 'recording' ? { status: 'editing' } : {}) },
    });
  }

  /**
   * MP-BE-003 흡수(P2) — 내 다이어리 목록. editStatus 필터(DRAFT|COMPLETED, P1과 동일 매핑),
   * 정렬(updated=Trip.updatedAt 기본 | created=createdAt), page/pageSize 페이지네이션.
   * 대표이미지는 목록용 썸네일(thumbKey, 원본 아님)만 006 규칙대로 비공개 TTL/Cache-Control로 presign.
   */
  async list(userId: bigint, query: ListTripsQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const where: Prisma.TripWhereInput = {
      userId,
      isDeleted: false,
      ...(query.editStatus === 'DRAFT' ? { status: { in: ['recording', 'editing'] } } : {}),
      ...(query.editStatus === 'COMPLETED' ? { status: 'completed' } : {}),
    };
    const orderBy: Prisma.TripOrderByWithRelationInput = query.sort === 'created' ? { createdAt: 'desc' } : { updatedAt: 'desc' };

    const [trips, total] = await Promise.all([
      this.prisma.trip.findMany({ where, orderBy, skip: toSkip(page, pageSize), take: pageSize }),
      this.prisma.trip.count({ where }),
    ]);

    // 표지 미디어 배치 조회 — 배경 표지(coverMediaId)와 렌더 표지(renderedCoverMediaId)를 **한 번에**
    // 모아 카드당 추가 쿼리를 만들지 않는다(/public/trips·/feed 의 기존 배치 패턴과 동일).
    // storageKey/mime 이 필요해진 이유: 예전엔 thumbKey(200px) 하나만 써서 select 가 그것뿐이었는데,
    // list(480px) 파생본 URL 을 만들려면 원본 키와 mime(사진/영상 분기)이 있어야 한다.
    const coverMediaIds = [
      ...new Set(
        trips
          .flatMap((t) => [t.coverMediaId, t.renderedCoverMediaId])
          .filter((id): id is bigint => id != null),
      ),
    ];
    const coverMedia = coverMediaIds.length
      ? await this.prisma.media.findMany({
          where: { id: { in: coverMediaIds }, status: 'ready' },
          // mime 은 응답에 안 나간다 — 사진/영상 분기용 내부 컬럼(영상에 파생본 키를 씌우면 404).
          select: { id: true, thumbKey: true, storageKey: true, mime: true },
        })
      : [];

    // ⚠️ TTL/Cache-Control 은 **비공개 상수**를 쓴다(S3_PRESIGN_TTL_SECONDS=300 / private).
    // /public/trips·/feed 의 공개 상수(3600 / public)를 그대로 복사하면 안 된다 — 이 목록은
    // **비공개·초안 다이어리까지 나오는 소유자 전용** 이라, 공개 값을 쓰면 비공개 표지 URL 이
    // 1시간짜리 public-cacheable 로 새어나간다(MediaService.get() 의 "소유자 분기는 항상 비공개
    // 값" 원칙과 같은 이유). 기존 coverThumbUrl 이 이미 이 상수를 쓰고 있어 정합도 맞다.
    const presignPrivate = (key: string) => this.s3.presignGet(key, S3_PRESIGN_TTL_SECONDS, PRIVATE_MEDIA_CACHE_CONTROL);
    const coverThumbById = new Map<string, string>();
    const coverUrlById = new Map<string, string>();
    const renderedUrlById = new Map<string, string>();
    // presign 은 로컬 서명 계산이라 네트워크가 없다 — 건수만큼 돌려도 왕복이 늘지 않는다.
    await Promise.all(
      coverMedia.map(async (m) => {
        const id = m.id.toString();
        if (m.thumbKey) coverThumbById.set(id, await presignPrivate(m.thumbKey));
        coverUrlById.set(id, await presignPrivate(mediaVariantKey(m.storageKey, m.mime, 'list')));
        renderedUrlById.set(id, await presignPrivate(mediaDerivativeKey(m.storageKey, 'list')));
      }),
    );

    const items = trips.map((t) => ({
      ...t,
      regionName: t.areaCode != null ? (SIDO_NAME_BY_AREA_CODE.get(t.areaCode) ?? null) : null,
      coverThumbUrl: t.coverMediaId != null ? (coverThumbById.get(t.coverMediaId.toString()) ?? null) : null,
      // 프론트 선택 우선순위: renderedCoverUrl ?? coverUrl ?? coverThumbUrl
      coverUrl: t.coverMediaId != null ? (coverUrlById.get(t.coverMediaId.toString()) ?? null) : null,
      renderedCoverUrl:
        t.renderedCoverMediaId != null ? (renderedUrlById.get(t.renderedCoverMediaId.toString()) ?? null) : null,
      editStatus: t.status === 'completed' ? 'COMPLETED' : 'DRAFT',
    }));

    return paginateWithTotal(items, page, pageSize, total);
  }

  /**
   * 타임라인 — 여행 + 기록(촬영시각순, 제외되지 않은 기록만) + TR-DATA-002 태그된 지역.
   * TR-DATA-004 흡수(P3) — Media는 스칼라 FK(tripItemId, @relation 미도입 — B1 정책 그대로)라
   * include 불가, 별도 조회 후 JS에서 머지(feed.service.ts 의 author/liked 조인과 동일 패턴).
   */
  async timeline(userId: bigint, tripId: bigint) {
    const trip = await this.ownedTrip(userId, tripId);
    const [items, regions] = await Promise.all([
      this.prisma.tripItem.findMany({
        where: { tripId, isExcluded: false },
        orderBy: [{ capturedAt: 'asc' }, { order: 'asc' }],
      }),
      this.prisma.tripRegion.findMany({ where: { tripId }, select: { regionId: true } }),
    ]);
    const itemIds = items.map((i) => i.id);
    // storageKey/mime 을 함께 가져온다 — 예전엔 id 만 줘서 프론트가 item 마다 GET /media/{id} 를
    // 한 번씩 더 불러야 사진이 떴다(N+1 왕복). 여기서 배치로 presign 하면 그 왕복이 사라진다.
    const media = itemIds.length
      ? await this.prisma.media.findMany({
          where: { tripItemId: { in: itemIds } },
          // mime 은 응답에 안 나간다 — 사진/영상 분기용 내부 컬럼(영상에 파생본 키를 씌우면 404).
          select: { id: true, tripItemId: true, storageKey: true, mime: true, status: true },
        })
      : [];
    const mediaByItemId = new Map(media.map((m) => [m.tripItemId, m]));

    // 장소명 — 확정 장소 우선. 이게 없어서 앱이 `kakao_...` id 만 받아 "장소 미지정" 으로 보였다.
    const placeName = await this.placeNameMap(items.map((i) => i.confirmedPlaceContentId ?? i.placeContentId));

    // 일자(dayNumber) — trip_daily_courses 에만 있어서 앱이 /daily-course 를 따로 불러 합쳐야 했다.
    // 타임라인 한 번으로 일자 그룹을 그릴 수 있게 item 에 얹는다(코스 행이 없으면 null).
    const courseByItemId = await this.dayCourseMap(tripId, itemIds);

    // 소유자 응답이라 **비공개 presign**(300s / private) — 초안·비공개 다이어리도 나오는 목록이라
    // 공개 경로의 3600s/public 을 쓰면 비공개 사진 URL 이 캐시가능한 형태로 샌다(GET /trips 와 같은 원칙).
    const itemsWithMedia = await Promise.all(
      items.map(async (i) => {
        const m = mediaByItemId.get(i.id);
        const pid = i.confirmedPlaceContentId ?? i.placeContentId;
        const c = courseByItemId.get(i.id);
        return {
          ...i,
          mediaId: m ? m.id.toString() : null,
          mediaUrl:
            m && m.status === 'ready'
              ? await this.s3.presignGet(
                  mediaVariantKey(m.storageKey, m.mime, 'detail'),
                  S3_PRESIGN_TTL_SECONDS,
                  PRIVATE_MEDIA_CACHE_CONTROL,
                )
              : null,
          placeName: pid ? (placeName.get(pid) ?? null) : null,
          dayNumber: c?.dayNumber ?? null,
          visitOrder: c?.visitOrder ?? null,
        };
      }),
    );

    // 본인 조회라 짧은 TTL·private 캐시(006 접근제어) — 공개 경로의 1시간 TTL 을 쓰지 않는다.
    // 편집 재진입에서 표지 한 장을 크게 띄우므로 detail(1080px).
    let renderedCoverUrl: string | null = null;
    if (trip.renderedCoverMediaId != null) {
      const rendered = await this.prisma.media.findFirst({
        where: { id: trip.renderedCoverMediaId, status: 'ready' },
        select: { storageKey: true },
      });
      renderedCoverUrl = rendered
        ? await this.s3.presignGet(mediaDerivativeKey(rendered.storageKey, 'detail'), S3_PRESIGN_TTL_SECONDS, PRIVATE_MEDIA_CACHE_CONTROL)
        : null;
    }

    return { ...trip, items: itemsWithMedia, regionIds: regions.map((r) => r.regionId), renderedCoverUrl };
  }

  async update(userId: bigint, tripId: bigint, dto: UpdateTripDto) {
    const trip = await this.ownedTrip(userId, tripId);
    // 공개 전환 시 publishedAt(공개 피드 정렬 기준) 세팅, 비공개 전환 시 제거.
    const data: { title?: string; visibility?: Visibility; publishedAt?: Date | null } = { ...dto };
    if (dto.visibility === 'public' && trip.visibility !== 'public') data.publishedAt = new Date();
    if (dto.visibility === 'private') data.publishedAt = null;
    return this.prisma.trip.update({ where: { id: tripId }, data });
  }

  /**
   * TR-BE-001 흡수(P2) — 소프트 삭제로 전환(여행기록 담당 설계 그대로). 기록은 안 지움 — Trip이
   * isDeleted=true 가 되는 순간 ownedTrip()이 항상 404 를 내서 본인에게도 즉시 접근 불가.
   * 실제 하드삭제는 계정삭제(account purge) 몫(별개 경로, 변경 없음).
   */
  async remove(userId: bigint, tripId: bigint) {
    await this.ownedTrip(userId, tripId);
    await this.prisma.trip.update({ where: { id: tripId }, data: { isDeleted: true, deletedAt: new Date() } });
    return { deleted: true };
  }

  /**
   * 기록 추가 + 위치 자동 장소매칭(TR-BE-005, P4) + TR-DATA-004 흡수(P3) 미디어 연결.
   * lat/lng 있으면 PlaceCache(여행기록 담당의 로컬 places 스텁 대신 COM-DATA-004 공용 참조)에서 반경 300m
   * 최근접 장소를 placeContentId 로 태깅 — PostGIS 있으면 ST_DWithin, 없으면 JS haversine 폴백
   * (findNearbyForRecordMatch() 내부에서 capability 감지로 자동 분기). 코스/탐색용 500m/3000m
   * 반경(places.service.ts nearby())과는 별개 — 그쪽은 안 건드림, 라이브 TourAPI 호출도 안 함.
   * mediaId는 기존 presigned 플로우(POST /media/upload-url → .../complete)로 이미 ready 처리된
   * Media만 연결 가능 — 새 업로드 경로 아님, MediaService/S3 쪽은 전혀 안 건드림.
   */
  async addItem(userId: bigint, tripId: bigint, dto: AddTripItemDto) {
    await this.ownedTrip(userId, tripId);

    // TR-BE-014 흡수(P6) — 같은 clientKey로 재요청되면(네트워크 재시도 등) 새로 안 만들고 기존 기록 그대로 반환
    if (dto.clientKey) {
      const existing = await this.prisma.tripItem.findUnique({ where: { tripId_clientKey: { tripId, clientKey: dto.clientKey } } });
      if (existing) {
        const existingMedia = await this.prisma.media.findFirst({ where: { tripItemId: existing.id }, select: { id: true } });
        return { ...existing, mediaId: existingMedia?.id.toString() ?? null, matchedPlace: null };
      }
    }

    // TR-DATA-003 record_order 대응 — 수동 재정렬용, capturedAt과 별개로 다음 순번 자동 부여
    const maxOrder = await this.prisma.tripItem.aggregate({ where: { tripId }, _max: { order: true } });
    const order = (maxOrder._max.order ?? 0) + 1;

    let mediaId: bigint | undefined;
    if (dto.mediaId != null) {
      const media = await this.prisma.media.findUnique({ where: { id: BigInt(dto.mediaId) } });
      if (!media) throw new NotFoundException({ code: 'MEDIA_NOT_FOUND', message: '미디어를 찾을 수 없음' });
      if (media.ownerId !== userId) throw new ForbiddenException({ code: 'FORBIDDEN', message: '본인 미디어만 연결할 수 있음' });
      if (media.status !== 'ready') {
        throw new ConflictException({ code: 'MEDIA_NOT_READY', message: `미디어가 아직 처리 중이거나 실패함(${media.status})` });
      }
      if (media.tripItemId != null) {
        throw new ConflictException({ code: 'MEDIA_ALREADY_ATTACHED', message: '이미 다른 기록에 연결된 미디어입니다' });
      }
      const derivedKind = media.mime?.startsWith('video/') ? 'video' : 'photo';
      if (derivedKind !== dto.kind) {
        throw new BadRequestException({ code: 'MEDIA_KIND_MISMATCH', message: `미디어 형식(${derivedKind})과 kind(${dto.kind})가 다릅니다` });
      }
      mediaId = media.id;
    }

    let placeContentId: string | undefined;
    let matchedPlace: { contentId: string; title: string; dist: string } | null = null;
    if (dto.lat != null && dto.lng != null) {
      try {
        const near = await this.placeCache.findNearbyForRecordMatch(dto.lat, dto.lng, RECORD_LOCATION_MATCH_RADIUS_METERS, 5);
        const hit = near[0];
        if (hit && hit.lat != null && hit.lng != null) {
          const distMeters = haversineKm({ lat: dto.lat, lng: dto.lng }, { lat: hit.lat, lng: hit.lng }) * 1000;
          placeContentId = hit.contentId;
          matchedPlace = { contentId: hit.contentId, title: hit.title ?? '', dist: distMeters.toFixed(1) };
        }
      } catch (e) {
        this.logger.debug(`장소 자동매칭 실패(무시): ${(e as Error).message}`);
      }
    }

    let item;
    try {
      item = await this.prisma.$transaction(async (tx) => {
        const created = await tx.tripItem.create({
          data: {
            tripId,
            kind: dto.kind,
            capturedAt: new Date(dto.capturedAt),
            lat: dto.lat,
            lng: dto.lng,
            note: dto.note,
            placeContentId,
            order,
            clientKey: dto.clientKey,
          },
        });
        if (mediaId != null) {
          // TR-SRV-007 — 실제 연결되는 순간 정리 대상 후보에서 해제(orphanedAt: null)
          await tx.media.update({ where: { id: mediaId }, data: { tripItemId: created.id, orphanedAt: null } });
        }
        return created;
      });
    } catch (e) {
      // TR-BE-014 — clientKey unique 제약 충돌(23505/P2002) = 동시 재시도 레이스(위 사전조회를
      // 둘 다 놓친 경우) → 에러 대신 먼저 커밋된 기존 기록을 그대로 반환(여행기록 담당 설계 그대로)
      if (dto.clientKey && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const existing = await this.prisma.tripItem.findUnique({ where: { tripId_clientKey: { tripId, clientKey: dto.clientKey } } });
        if (existing) {
          const existingMedia = await this.prisma.media.findFirst({ where: { tripItemId: existing.id }, select: { id: true } });
          return { ...existing, mediaId: existingMedia?.id.toString() ?? null, matchedPlace: null };
        }
      }
      throw e;
    }
    if (placeContentId) await this.dailyCourse.recompute(tripId); // TR-BE-012 — 위치 확정된 기록 추가 시에만 재계산
    return { ...item, mediaId: mediaId?.toString() ?? null, matchedPlace };
  }

  /**
   * TR-BE-006 흡수(P4) — 촬영 위치 수정(사용자가 지도에서 직접 확정). 자동매칭 결과(placeContentId)는
   * 감사 추적용으로 그대로 두고, confirmedPlaceContentId/isManuallyEdited만 갱신(여행기록 담당 설계 그대로).
   */
  async confirmItemLocation(userId: bigint, tripId: bigint, itemId: bigint, dto: ConfirmItemLocationDto) {
    await this.ownedTrip(userId, tripId);
    const item = await this.prisma.tripItem.findFirst({ where: { id: itemId, tripId } });
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND', message: '기록을 찾을 수 없음' });
    const updated = await this.prisma.tripItem.update({
      where: { id: itemId },
      data: { confirmedPlaceContentId: dto.placeContentId, isManuallyEdited: true },
    });
    await this.dailyCourse.recompute(tripId); // TR-BE-012 — 위치 확정이 코스 구성에 영향
    // 확정 장소가 바뀌면 지역 태깅도 달라진다 — 누적이 아니라 **재계산**이라 장소를 바꾸거나 빼도
    // stale 지역이 남지 않는다(TripRegionService 주석 참고). 실패해도 위치 확정 자체는 이미 성공이다.
    await this.tripRegion.recompute(tripId);
    return updated;
  }

  /**
   * 개별 기록 삭제 (위치 삭제 포함 — 프라이버시).
   * TR-BE-009 흡수(P2) — 완성된 여행(status=completed)의 기록은 삭제 불가(409, 여행기록 담당 설계 그대로).
   * TR-DATA-004 흡수(P3) — 연결된 Media가 있으면 tripItemId만 해제(detach), Media row·S3 원본은
   * 안 지움(기존에도 TripItem 삭제가 S3를 안 건드렸음 — 그 정책 그대로 유지).
   * TR-BE-011 흡수(P5) — 연결된 꾸미기(TripItemDecoration)는 스칼라 FK라 cascade 없음, 명시 삭제.
   */
  async removeItem(userId: bigint, tripId: bigint, itemId: bigint) {
    const trip = await this.ownedTrip(userId, tripId);
    if (trip.status === 'completed') {
      throw new ConflictException({
        code: 'TRIP_ALREADY_COMPLETED',
        message: '완성된 여행의 기록은 삭제할 수 없습니다. 편집 상태로 먼저 전환해주세요.',
      });
    }
    const item = await this.prisma.tripItem.findFirst({ where: { id: itemId, tripId } });
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND', message: '기록을 찾을 수 없음' });
    // TR-SRV-007 — detach 되는 미디어는 이 시점부터 정리 유예기간 카운트 시작(orphanedAt: now())
    await this.prisma.$transaction([
      this.prisma.media.updateMany({ where: { tripItemId: itemId }, data: { tripItemId: null, orphanedAt: new Date() } }),
      this.prisma.tripItemDecoration.deleteMany({ where: { tripItemId: itemId } }),
      this.prisma.tripItem.delete({ where: { id: itemId } }),
    ]);
    await this.dailyCourse.recompute(tripId); // TR-BE-012 — 삭제된 기록이 코스에 있었을 수 있음
    return { deleted: true };
  }

  /**
   * TR-BE-010 흡수(P5) — 표지 편집. coverMediaId(기존 필드) 재사용, 꾸미기 필드만 갱신.
   * 미디어 연결 검증은 addItem()의 mediaId 검증과 동일 규칙(소유권 + ready 상태).
   */
  async setCover(userId: bigint, tripId: bigint, dto: SetTripCoverDto) {
    const trip = await this.ownedTrip(userId, tripId);

    let coverMediaId: bigint | undefined;
    if (dto.coverMediaId != null) {
      const media = await this.prisma.media.findUnique({ where: { id: BigInt(dto.coverMediaId) } });
      if (!media) throw new NotFoundException({ code: 'MEDIA_NOT_FOUND', message: '미디어를 찾을 수 없음' });
      if (media.ownerId !== userId) throw new ForbiddenException({ code: 'FORBIDDEN', message: '본인 미디어만 표지로 지정할 수 있음' });
      if (media.status !== 'ready') {
        throw new ConflictException({ code: 'MEDIA_NOT_READY', message: `미디어가 아직 처리 중이거나 실패함(${media.status})` });
      }
      coverMediaId = media.id;
    }

    // 렌더 표지도 배경과 똑같이 소유자·ready 를 확인한다 — 남의 미디어 지정 차단, 인코딩 미완료
    // 이미지가 목록 썸네일로 새어나가는 것 방지.
    let renderedCoverMediaId: bigint | undefined;
    if (dto.renderedCoverMediaId != null) {
      const media = await this.prisma.media.findUnique({ where: { id: BigInt(dto.renderedCoverMediaId) } });
      if (!media) throw new NotFoundException({ code: 'MEDIA_NOT_FOUND', message: '미디어를 찾을 수 없음' });
      if (media.ownerId !== userId) throw new ForbiddenException({ code: 'FORBIDDEN', message: '본인 미디어만 표지로 지정할 수 있음' });
      if (media.status !== 'ready') {
        throw new ConflictException({ code: 'MEDIA_NOT_READY', message: `미디어가 아직 처리 중이거나 실패함(${media.status})` });
      }
      renderedCoverMediaId = media.id;
    }

    // TR-SRV-007 — 새 표지는 정리 후보에서 해제, 밀려나는 이전 표지는 이 시점부터 유예기간 시작
    // (tripItemId 로 어딘가 붙어있진 않은지 방어적으로 확인 — 정상 흐름에선 표지 미디어는 tripItemId
    // 가 없지만, 혹시라도 있으면 그쪽 참조가 우선이라 orphanedAt 을 건드리지 않는다).
    const previousCoverMediaId = trip.coverMediaId;
    const previousRenderedCoverMediaId = trip.renderedCoverMediaId;
    return this.prisma.$transaction(async (tx) => {
      if (coverMediaId != null) {
        await tx.media.update({ where: { id: coverMediaId }, data: { orphanedAt: null } });
      }
      if (previousCoverMediaId != null && previousCoverMediaId !== coverMediaId) {
        await tx.media.updateMany({
          where: { id: previousCoverMediaId, tripItemId: null },
          data: { orphanedAt: new Date() },
        });
      }
      // 렌더 표지도 같은 규칙 — 새 것은 정리 후보에서 해제, 밀려난 것은 유예기간 시작.
      if (renderedCoverMediaId != null) {
        await tx.media.update({ where: { id: renderedCoverMediaId }, data: { orphanedAt: null } });
      }
      if (previousRenderedCoverMediaId != null && previousRenderedCoverMediaId !== renderedCoverMediaId) {
        await tx.media.updateMany({
          where: { id: previousRenderedCoverMediaId, tripItemId: null },
          data: { orphanedAt: new Date() },
        });
      }
      return tx.trip.update({
        where: { id: tripId },
        data: {
          ...(coverMediaId != null ? { coverMediaId } : {}),
          ...(renderedCoverMediaId != null ? { renderedCoverMediaId } : {}),
          ...(dto.titleFont !== undefined ? { coverTitleFont: dto.titleFont } : {}),
          ...(dto.stickerLayout !== undefined ? { coverStickerLayout: dto.stickerLayout as Prisma.InputJsonValue } : {}),
        },
      });
    });
  }

  /** TR-BE-011 흡수(P5) — 장소별 꾸미기 저장(원본 미디어와 분리 저장 — Media/TripItem 안 건드림). */
  async setItemDecoration(userId: bigint, tripId: bigint, itemId: bigint, dto: SetItemDecorationDto) {
    await this.ownedTrip(userId, tripId);
    const item = await this.prisma.tripItem.findFirst({ where: { id: itemId, tripId } });
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND', message: '기록을 찾을 수 없음' });

    return this.prisma.tripItemDecoration.upsert({
      where: { tripItemId: itemId },
      create: { tripItemId: itemId, textContent: dto.textContent, font: dto.font, stickerLayout: dto.stickerLayout as Prisma.InputJsonValue | undefined },
      update: { textContent: dto.textContent, font: dto.font, stickerLayout: dto.stickerLayout as Prisma.InputJsonValue | undefined },
    });
  }

  /** TR-BE-011 흡수(P5) — 장소별 꾸미기 조회(재진입 시 편집 상태 복원). 없으면 null. */
  async getItemDecoration(userId: bigint, tripId: bigint, itemId: bigint) {
    await this.ownedTrip(userId, tripId);
    const item = await this.prisma.tripItem.findFirst({ where: { id: itemId, tripId } });
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND', message: '기록을 찾을 수 없음' });
    return this.prisma.tripItemDecoration.findUnique({ where: { tripItemId: itemId } });
  }

  /** TR-BE-012 흡수(P5) — 저장된 일자별 코스 조회. day 지정 시 해당 일자만. */
  async getDailyCourse(userId: bigint, tripId: bigint, day?: number) {
    await this.ownedTrip(userId, tripId);
    return this.dailyCourse.get(tripId, day);
  }

  /**
   * TR-BE-013 흡수(P6) — 공개 여행 목록(비인증). visibility=public AND isDeleted=false 인 것만
   * — private/friends/삭제된 여행은 이 쿼리 자체에서 걸러짐(비인증 사용자에게 노출 경로 없음).
   * 표지가 있으면 그 미디어도 공개 범위(=이미 필터 통과한 여행) 내에서만 presign.
   *
   * viewerId 는 OptionalJwtAuthGuard 가 채워주는 **선택적** 뷰어다(2026-09-17 차단 커버리지).
   * 로그인 상태면 상호 차단 작성자를 빼고, 비로그인이면 `AND: []` 라 도입 전과 같은 쿼리가 나간다.
   * ⚠️ 차단 조건을 스프레드가 아니라 `AND` 로 넣는 이유: 아래 `userId: BigInt(query.userId)`
   * (작성자 지정 조회)와 키가 겹쳐서, 스프레드하면 둘 중 하나가 조용히 사라진다.
   */
  async listPublic(query: ListPublicTripsQueryDto, viewerId?: bigint) {
    const page = query.page ?? DEFAULT_PAGE;
    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    const trips = await this.prisma.trip.findMany({
      where: {
        // status 를 안 봐서 미완성(임시저장) 다이어리가 비인증 공개 목록에 노출되고 있었다
        ...PUBLISHED_DIARY_FILTER,
        ...(query.userId ? { userId: BigInt(query.userId) } : {}),
        ...(query.regionId ? { regions: { some: { regionId: query.regionId } } } : {}),
        AND: await this.blockFilter.excludeBlockedAuthors(viewerId),
      },
      // 비인증 공개 응답이라 Prisma 단계에서 화이트리스트로 자른다(PUBLIC_TRIP_SELECT).
      // 응답 매핑에서 거르는 것보다 한 단계 앞이라, Trip 에 컬럼이 추가돼도 쿼리가 아예 안 집어온다.
      select: PUBLIC_TRIP_SELECT,
      orderBy: { createdAt: 'desc' },
      // ⚠️ 예전엔 offset(0-base)을 그대로 받았다. 이제 page(1-base)를 받아 toSkip 한 곳에서만
      // 변환한다 — off-by-one 이 여기저기 흩어지지 않게.
      skip: toSkip(page, pageSize),
      take: pageSize + 1, // 한 건 더 읽어 hasNext 판정(비인증 공개 목록이라 count 비용을 안 쓴다)
    });
    const { rows: pageTrips, hasNext } = sliceLookahead(trips, pageSize);

    const coverMediaIds = pageTrips.map((t) => t.coverMediaId).filter((id): id is bigint => id != null);
    // 렌더 표지도 같이 모아 한 번에 조회한다(카드당 추가 쿼리 금지 — 기존 배치 패턴 그대로).
    const renderedIds = [...new Set(pageTrips.map((t) => t.renderedCoverMediaId).filter((v): v is bigint => v != null))];
    const allCoverIds = [...new Set([...coverMediaIds, ...renderedIds])];
    const coverMedia = allCoverIds.length
      ? await this.prisma.media.findMany({
          where: { id: { in: allCoverIds }, status: 'ready' },
          // mime 은 응답에 안 나간다 — 사진/영상 분기용 내부 컬럼(영상에 파생본 키를 씌우면 404).
          select: { id: true, storageKey: true, mime: true },
        })
      : [];
    const coverUrlById = new Map(
      await Promise.all(
        coverMedia.map(
          // 목록 카드는 list(480px) — 원본은 평균 1.4MB 라 카드 10장이면 14MB 가 나간다.
          async (m) =>
            [
              m.id.toString(),
              await this.s3.presignGet(mediaVariantKey(m.storageKey, m.mime, 'list'), PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL),
            ] as const,
        ),
      ),
    );
    // 카드 썸네일은 list(480px) 파생본 — 원본(1~2.5MB)을 목록에 깔면 스크롤이 그대로 느려진다.
    const renderedUrlById = new Map(
      await Promise.all(
        coverMedia.map(
          async (m) =>
            [
              m.id.toString(),
              await this.s3.presignGet(mediaDerivativeKey(m.storageKey, 'list'), PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL),
            ] as const,
        ),
      ),
    );

    // §3-2 스칼라 FK 정책이라 user 관계 조인이 없다 — id 를 모아 한 번에 조회한다(N+1 방지).
    const authorIds = [...new Set(pageTrips.map((t) => t.userId))];
    const authors = authorIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, nickname: true } })
      : [];
    const nicknameById = new Map(authors.map((a) => [a.id.toString(), a.nickname]));

    const items = pageTrips.map((t) =>
      toPublicTrip(
        t,
        t.coverMediaId != null ? (coverUrlById.get(t.coverMediaId.toString()) ?? null) : null,
        nicknameById.get(t.userId.toString()) ?? null,
        t.renderedCoverMediaId != null ? (renderedUrlById.get(t.renderedCoverMediaId.toString()) ?? null) : null,
      ),
    );
    return paginateLookahead(items, page, pageSize, hasNext);
  }

  /**
   * TR-BE-013 흡수(P6) — 공개 여행 상세(비인증). trip 조회 자체가 visibility=public AND
   * isDeleted=false 로 게이트돼 있어서, private/friends/삭제된 여행·그 미디어는 이 시점에 404로
   * 완전히 차단됨(이후 어떤 쿼리도 안 나감 — 미디어 presign 자체가 발생하지 않음).
   *
   * 차단한 작성자의 다이어리도 같은 404 로 막는다(2026-09-17) — 403 이 아니라 404 인 건
   * `SocialService.visibleTrip()` 과 같은 규약이다(존재 자체를 노출하지 않음). 차단 조건이 where 에
   * 들어가 있어 **미디어 presign 을 포함한 이후 쿼리가 아예 안 나가는** 것도 목록과 동일하다.
   */
  async getPublic(tripId: bigint, viewerId?: bigint) {
    const trip = await this.prisma.trip.findFirst({
      where: await this.publishedTripWhere(tripId, viewerId), // 공개 일자별 코스와 같은 판정식
      select: PUBLIC_TRIP_SELECT, // 목록과 같은 화이트리스트 — 두 라우트가 갈리지 않게 한 곳에서만 정의
    });
    if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '공개된 여행을 찾을 수 없음' });

    const [items, regions] = await Promise.all([
      this.prisma.tripItem.findMany({
        where: { tripId, isExcluded: false },
        select: PUBLIC_TRIP_ITEM_SELECT, // clientKey(클라이언트 멱등키)·isExcluded 등 내부 필드 제외
        orderBy: [{ capturedAt: 'asc' }, { order: 'asc' }],
      }),
      this.prisma.tripRegion.findMany({ where: { tripId }, select: { regionId: true } }),
    ]);

    const itemIds = items.map((i) => i.id);
    const media = itemIds.length
      ? await this.prisma.media.findMany({
          where: { tripItemId: { in: itemIds }, status: 'ready' },
          select: { id: true, tripItemId: true, storageKey: true, thumbKey: true, mime: true },
        })
      : [];
    const mediaByItemId = new Map(media.map((m) => [m.tripItemId, m]));

    // 공개 응답의 "장소" 해석 — 확정 장소(confirmedPlaceContentId)가 있으면 그걸 쓴다.
    // ⚠️ 확정 장소 컬럼은 PUBLIC_TRIP_ITEM_SELECT 에 **넣지 않는다**(공개 금지 내부 편집 상태로
    // 분류돼 있다 — verify-public-contract 차단 목록). 그래서 여기서 별도 쿼리로만 읽어 **효과값을
    // placeContentId 에 채워 내보낸다** — 뷰어에게 필요한 건 "어느 장소인가" 이고, 확정했는지 여부는
    // 아니다. 이 처리가 없으면 위치를 확정한 기록이 공개에서 장소 없이 보인다(2026-09-19 실측).
    const effective = itemIds.length
      ? await this.prisma.tripItem.findMany({
          where: { id: { in: itemIds } },
          select: { id: true, placeContentId: true, confirmedPlaceContentId: true },
        })
      : [];
    const effectivePlaceByItemId = new Map(
      effective.map((e) => [e.id.toString(), e.confirmedPlaceContentId ?? e.placeContentId]),
    );
    const placeName = await this.placeNameMap([...effectivePlaceByItemId.values()]);

    // 일자 — 남의 다이어리를 여는 뷰어는 소유자 전용 /trips/:id/daily-course 가 404 라 일자를 알 방법이
    // 아예 없었다(2026-09-19 운영 로그 실측: 앱이 그 경로를 부르고 404 를 받아 전 기록이 1일차로 뭉쳤다).
    const courseByItemId = await this.dayCourseMap(tripId, itemIds);

    const itemsWithMedia = await Promise.all(
      items.map(async (i) => {
        const m = mediaByItemId.get(i.id);
        const pid = effectivePlaceByItemId.get(i.id.toString()) ?? null;
        const c = courseByItemId.get(i.id);
        return {
          ...i,
          id: i.id.toString(),
          placeContentId: pid, // 확정본으로 덮어쓴다(위 주석 참고)
          placeName: pid ? (placeName.get(pid) ?? null) : null,
          dayNumber: c?.dayNumber ?? null,
          visitOrder: c?.visitOrder ?? null,
          mediaId: m ? m.id.toString() : null,
          // 상세 타임라인은 detail(1080px) — MediaPreview 가 화면폭 밴드로 그려서 원본이 필요 없다.
          // 영상은 play.mp4 그대로(재생 URL). 원본 접근은 GET /media/{id} 의 url 로 남아 있다.
          mediaUrl: m ? await this.s3.presignGet(mediaVariantKey(m.storageKey, m.mime, 'detail'), PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL) : null,
          thumbUrl: m?.thumbKey ? await this.s3.presignGet(m.thumbKey, PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL) : null,
        };
      }),
    );

    let coverUrl: string | null = null;
    if (trip.coverMediaId != null) {
      const cover = await this.prisma.media.findFirst({ where: { id: trip.coverMediaId, status: 'ready' }, select: { storageKey: true, mime: true } });
      // 상세는 표지를 크게 보여주므로 detail(1080px).
      coverUrl = cover
        ? await this.s3.presignGet(mediaVariantKey(cover.storageKey, cover.mime, 'detail'), PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL)
        : null;
    }

    // 상세는 표지 한 장을 크게 보여주는 화면이라 detail(1080px) 파생본을 쓴다(목록은 list/480).
    let renderedCoverUrl: string | null = null;
    if (trip.renderedCoverMediaId != null) {
      const rendered = await this.prisma.media.findFirst({ where: { id: trip.renderedCoverMediaId, status: 'ready' }, select: { storageKey: true } });
      renderedCoverUrl = rendered
        ? await this.s3.presignGet(mediaDerivativeKey(rendered.storageKey, 'detail'), PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL)
        : null;
    }

    const author = await this.prisma.user.findUnique({ where: { id: trip.userId }, select: { nickname: true } });

    // 안쪽 페이지 꾸미기(일자별 editorState) — 예전엔 표지만 꾸며지고 본문은 남에게 기본 배치로 보였다.
    // ⚠️ 이 호출은 **위 trip 조회가 게이트를 통과한 뒤에만** 도달한다(PUBLISHED_DIARY_FILTER +
    // 차단필터 + hiddenAt). 그래서 게이팅을 여기서 다시 적지 않는다 — 조건을 복사하면 한쪽만
    // 고쳐졌을 때 조용히 갈린다(public-diary.filter.ts 가 겪은 사고와 같은 계열).
    const editorDays = await this.publicEditorDays(tripId, trip.userId);

    return {
      ...toPublicTrip(trip, coverUrl, author?.nickname ?? null, renderedCoverUrl),
      items: itemsWithMedia,
      regionIds: regions.map((r) => r.regionId),
      editorDays,
    };
  }

  /**
   * 공개 일자별 코스 — 남의 다이어리를 여는 뷰어용.
   *
   * 왜 필요한가: 소유자 라우트 `GET /trips/:id/daily-course` 는 `ownedTrip()` 을 타서 **남의
   * 다이어리면 404** 다. 그래서 앱이 남의 다이어리에서 "일자별 경로" 를 열면 아무것도 못 받았다
   * (2026-09-19 운영 로그 실측 — 그 경로로 404 가 4번 찍혔다).
   *
   * 게이트는 `getPublic()` 과 **같은 판정식**(`publishedTripWhere`)이다 — "상세는 404 인데 코스는
   * 200" 같은 어긋남이 생기지 않게 조건을 한 곳에만 둔다. 컬럼은 `PUBLIC_DAILY_COURSE_SELECT`
   * 화이트리스트로만 나간다(소유자용 `get()` 은 전 컬럼이라 재사용 금지).
   */
  async getPublicDailyCourse(tripId: bigint, viewerId?: bigint, day?: number) {
    const trip = await this.prisma.trip.findFirst({
      where: await this.publishedTripWhere(tripId, viewerId),
      select: { id: true }, // 존재 판정만 — 응답에 트립 정보를 싣지 않는다
    });
    // 비공개·미완성·삭제·운영자 숨김·차단 작성자 — 이유를 구분하지 않고 전부 같은 404
    // (getPublic() 과 문구까지 동일하게 맞춘다: 어느 쪽이 404 인지로 존재를 추론할 수 없게)
    if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '공개된 여행을 찾을 수 없음' });

    return this.dailyCourse.getPublic(tripId, day);
  }

  /**
   * 공개 상세에 실을 일자별 꾸미기.
   *
   * 게시 후 편집 누출이 없는 이유(설계 근거): `DiaryEditorStateService.autosave()` 가
   * `status === 'completed'` 면 409 로 막는다. 공개는 completed 일 때만 뜨므로 **공개 중인
   * 다이어리는 편집 자체가 불가능**하고, 고치려면 editing 으로 내려야 하는데 그 순간 공개에서
   * 빠진다. 그래서 스냅샷 컬럼 없이 라이브 row 를 그대로 노출해도 안전하다.
   *
   * 미디어 소유권: `publish()` 가 editorState 가 참조하는 mediaId 를 전부 MEDIA_NOT_OWNED /
   * NOT_READY 로 검증하므로 게시된 것은 이미 안전하다. 그래도 **여기서 ownerId 를 한 겹 더 본다**
   * — 공개로 나가는 경로가 남의 검증에만 기대면 그 검증이 바뀌었을 때 조용히 샌다.
   *
   * 공개 계약: revision·updatedAt 은 내보내지 않는다(내부 편집 상태이고 작성자의 편집 시점이
   * 드러난다). 꾸미기가 없으면 null 이 아니라 **빈 배열** (items·regionIds 와 일관).
   */
  private async publicEditorDays(tripId: bigint, ownerId: bigint) {
    const rows = await this.prisma.diaryEditorState.findMany({
      where: { tripId },
      orderBy: [{ dayNumber: 'asc' }],
      select: { dayNumber: true, editorState: true },
    });
    if (!rows.length) return [];

    type EditorObject = { objectType?: string; mediaId?: string } & Record<string, unknown>;
    const objectsOf = (row: (typeof rows)[number]): EditorObject[] =>
      ((row.editorState as { objects?: EditorObject[] } | null)?.objects ?? []).filter((o) => o && typeof o === 'object');

    // IMAGE 객체가 참조하는 mediaId 수집 — 숫자가 아닌 값(초안에 들어간 쓰레기)은 버린다.
    const mediaIds = [
      ...new Set(
        rows
          .flatMap(objectsOf)
          .filter((o) => o.objectType === 'IMAGE' && typeof o.mediaId === 'string')
          .map((o) => o.mediaId as string)
          .filter((id) => /^\d+$/.test(id)),
      ),
    ];

    // ★ 방어적 재확인 — 작성자 소유 + ready 인 것만 presign 한다. 하나라도 어긋나면 그 객체는
    //   URL 없이 나가고(프론트가 빈 자리로 그린다), 남의 비공개 미디어가 공개로 새지 않는다.
    const media = mediaIds.length
      ? await this.prisma.media.findMany({
          where: { id: { in: mediaIds.map((id) => BigInt(id)) }, ownerId, status: 'ready' },
          select: { id: true, storageKey: true, mime: true },
        })
      : [];

    // 공개 상세라 공개 presign 상수를 쓴다(비공개 소유자 목록의 300s/private 와 반대 — 맥락이 다르다).
    // 크기는 detail(1080px) — 본문 꾸미기는 화면 폭으로 크게 그려진다(목록의 list/480 과 다름).
    const urlById = new Map<string, string>();
    await Promise.all(
      media.map(async (m) => {
        urlById.set(
          m.id.toString(),
          await this.s3.presignGet(
            mediaVariantKey(m.storageKey, m.mime, 'detail'),
            PUBLIC_S3_PRESIGN_TTL_SECONDS,
            PUBLIC_MEDIA_CACHE_CONTROL,
          ),
        );
      }),
    );

    return rows.map((row) => ({
      dayNumber: row.dayNumber,
      editorState: {
        // 객체 shape 은 GET /trips/{id}/editor 와 **동일**하게 그대로 통과시킨다(color 포함).
        // IMAGE 에만 mediaUrl 을 더한다 — editorState 미디어가 items[] 에 없을 수도 있어
        // 프론트가 items 크로스참조에 의존하면 안 된다.
        objects: objectsOf(row).map((o) =>
          o.objectType === 'IMAGE' && typeof o.mediaId === 'string'
            ? { ...o, mediaUrl: urlById.get(o.mediaId) ?? null }
            : o,
        ),
      },
    }));
  }
}
