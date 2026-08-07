import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, TripStatus, Visibility } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PlaceCacheService } from '../places/place-cache.service';
import { S3Service } from '../../integrations/s3/s3.service';
import { DailyCourseService } from './daily-course.service';
import {
  AddTripItemDto,
  ChangeTripStatusDto,
  ConfirmItemLocationDto,
  CreateTripDto,
  ListPublicTripsQueryDto,
  SetItemDecorationDto,
  SetTripCoverDto,
  UpdateTripDto,
} from './dto/trip.dto';
import { haversineKm } from '../recommend/course-router';
import { PUBLIC_MEDIA_CACHE_CONTROL, PUBLIC_S3_PRESIGN_TTL_SECONDS } from '../media/media.constants';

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
  ) {}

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

  /** 여행 END */
  async end(userId: bigint, tripId: bigint) {
    await this.ownedTrip(userId, tripId);
    return this.prisma.trip.update({ where: { id: tripId }, data: { endedAt: new Date() } });
  }

  /** 내 여행 목록 (최근 시작순, 삭제된 여행 제외) */
  list(userId: bigint) {
    return this.prisma.trip.findMany({ where: { userId, isDeleted: false }, orderBy: { startedAt: 'desc' } });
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
    const media = itemIds.length
      ? await this.prisma.media.findMany({ where: { tripItemId: { in: itemIds } }, select: { id: true, tripItemId: true } })
      : [];
    const mediaIdByItemId = new Map(media.map((m) => [m.tripItemId, m.id]));
    const itemsWithMedia = items.map((i) => ({ ...i, mediaId: mediaIdByItemId.get(i.id)?.toString() ?? null }));
    return { ...trip, items: itemsWithMedia, regionIds: regions.map((r) => r.regionId) };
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

    // TR-SRV-007 — 새 표지는 정리 후보에서 해제, 밀려나는 이전 표지는 이 시점부터 유예기간 시작
    // (tripItemId 로 어딘가 붙어있진 않은지 방어적으로 확인 — 정상 흐름에선 표지 미디어는 tripItemId
    // 가 없지만, 혹시라도 있으면 그쪽 참조가 우선이라 orphanedAt 을 건드리지 않는다).
    const previousCoverMediaId = trip.coverMediaId;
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
      return tx.trip.update({
        where: { id: tripId },
        data: {
          ...(coverMediaId != null ? { coverMediaId } : {}),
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
   */
  async listPublic(query: ListPublicTripsQueryDto) {
    const limit = query.limit ?? 20;
    const offset = query.offset ?? 0;
    const trips = await this.prisma.trip.findMany({
      where: {
        visibility: 'public',
        isDeleted: false,
        ...(query.regionId ? { regions: { some: { regionId: query.regionId } } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });

    const coverMediaIds = trips.map((t) => t.coverMediaId).filter((id): id is bigint => id != null);
    const coverMedia = coverMediaIds.length
      ? await this.prisma.media.findMany({ where: { id: { in: coverMediaIds }, status: 'ready' }, select: { id: true, storageKey: true } })
      : [];
    const coverUrlById = new Map(
      await Promise.all(
        coverMedia.map(
          async (m) => [m.id.toString(), await this.s3.presignGet(m.storageKey, PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL)] as const,
        ),
      ),
    );

    return trips.map((t) => ({ ...t, coverUrl: t.coverMediaId != null ? (coverUrlById.get(t.coverMediaId.toString()) ?? null) : null }));
  }

  /**
   * TR-BE-013 흡수(P6) — 공개 여행 상세(비인증). trip 조회 자체가 visibility=public AND
   * isDeleted=false 로 게이트돼 있어서, private/friends/삭제된 여행·그 미디어는 이 시점에 404로
   * 완전히 차단됨(이후 어떤 쿼리도 안 나감 — 미디어 presign 자체가 발생하지 않음).
   */
  async getPublic(tripId: bigint) {
    const trip = await this.prisma.trip.findFirst({ where: { id: tripId, visibility: 'public', isDeleted: false } });
    if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '공개된 여행을 찾을 수 없음' });

    const [items, regions] = await Promise.all([
      this.prisma.tripItem.findMany({ where: { tripId, isExcluded: false }, orderBy: [{ capturedAt: 'asc' }, { order: 'asc' }] }),
      this.prisma.tripRegion.findMany({ where: { tripId }, select: { regionId: true } }),
    ]);

    const itemIds = items.map((i) => i.id);
    const media = itemIds.length
      ? await this.prisma.media.findMany({
          where: { tripItemId: { in: itemIds }, status: 'ready' },
          select: { id: true, tripItemId: true, storageKey: true, thumbKey: true },
        })
      : [];
    const mediaByItemId = new Map(media.map((m) => [m.tripItemId, m]));

    const itemsWithMedia = await Promise.all(
      items.map(async (i) => {
        const m = mediaByItemId.get(i.id);
        return {
          ...i,
          mediaId: m ? m.id.toString() : null,
          mediaUrl: m ? await this.s3.presignGet(m.storageKey, PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL) : null,
          thumbUrl: m?.thumbKey ? await this.s3.presignGet(m.thumbKey, PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL) : null,
        };
      }),
    );

    let coverUrl: string | null = null;
    if (trip.coverMediaId != null) {
      const cover = await this.prisma.media.findFirst({ where: { id: trip.coverMediaId, status: 'ready' }, select: { storageKey: true } });
      coverUrl = cover ? await this.s3.presignGet(cover.storageKey, PUBLIC_S3_PRESIGN_TTL_SECONDS, PUBLIC_MEDIA_CACHE_CONTROL) : null;
    }

    return { ...trip, items: itemsWithMedia, regionIds: regions.map((r) => r.regionId), coverUrl };
  }
}
