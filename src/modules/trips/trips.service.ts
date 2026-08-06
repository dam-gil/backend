import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { TripStatus, Visibility } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PlacesService } from '../places/places.service';
import { AddTripItemDto, ChangeTripStatusDto, CreateTripDto, UpdateTripDto } from './dto/trip.dto';

// TR-BE-002 흡수(P2) — 여행기록 담당 상태머신 그대로: RECORDING→EDITING, EDITING→RECORDING|COMPLETED, COMPLETED→EDITING
const ALLOWED_STATUS_TRANSITIONS: Record<TripStatus, TripStatus[]> = {
  recording: ['editing'],
  editing: ['recording', 'completed'],
  completed: ['editing'],
};

@Injectable()
export class TripsService {
  private readonly logger = new Logger(TripsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly places: PlacesService,
  ) {}

  /** 소유권 확인 — 없거나 남의 여행이거나 삭제됐으면 404(존재 노출 방지) */
  private async ownedTrip(userId: bigint, tripId: bigint) {
    const trip = await this.prisma.trip.findFirst({ where: { id: tripId, userId, isDeleted: false } });
    if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });
    return trip;
  }

  /** 여행 Start (공개로 시작하면 publishedAt 세팅 → 공개 피드 노출) + TR-DATA-002 지역 태깅 */
  async create(userId: bigint, dto: CreateTripDto) {
    const publishAt = dto.visibility === 'public' ? new Date() : undefined;
    const trip = await this.prisma.trip.create({
      data: {
        userId,
        title: dto.title,
        ...(dto.visibility ? { visibility: dto.visibility } : {}),
        ...(publishAt ? { publishedAt: publishAt } : {}),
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

  /** 타임라인 — 여행 + 기록(촬영시각순, 제외되지 않은 기록만) + TR-DATA-002 태그된 지역 */
  async timeline(userId: bigint, tripId: bigint) {
    const trip = await this.ownedTrip(userId, tripId);
    const [items, regions] = await Promise.all([
      this.prisma.tripItem.findMany({
        where: { tripId, isExcluded: false },
        orderBy: [{ capturedAt: 'asc' }, { order: 'asc' }],
      }),
      this.prisma.tripRegion.findMany({ where: { tripId }, select: { regionId: true } }),
    ]);
    return { ...trip, items, regionIds: regions.map((r) => r.regionId) };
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
   * 기록 추가 + 위치 자동 장소매칭.
   * lat/lng 있으면 locationBasedList2(B2)로 반경 500m 최근접 관광지를 placeContentId 로 태깅.
   */
  async addItem(userId: bigint, tripId: bigint, dto: AddTripItemDto) {
    await this.ownedTrip(userId, tripId);

    // TR-DATA-003 record_order 대응 — 수동 재정렬용, capturedAt과 별개로 다음 순번 자동 부여
    const maxOrder = await this.prisma.tripItem.aggregate({ where: { tripId }, _max: { order: true } });
    const order = (maxOrder._max.order ?? 0) + 1;

    let placeContentId: string | undefined;
    let matchedPlace: { contentId: string; title: string; dist: string } | null = null;
    if (dto.lat != null && dto.lng != null) {
      try {
        const near = await this.places.nearby(String(dto.lat), String(dto.lng), '500', undefined, '5');
        const hit = near.items[0];
        if (hit) {
          placeContentId = hit.contentid;
          matchedPlace = { contentId: hit.contentid, title: hit.title, dist: hit.dist };
        }
      } catch (e) {
        this.logger.debug(`장소 자동매칭 실패(무시): ${(e as Error).message}`);
      }
    }

    const item = await this.prisma.tripItem.create({
      data: {
        tripId,
        kind: dto.kind,
        capturedAt: new Date(dto.capturedAt),
        lat: dto.lat,
        lng: dto.lng,
        note: dto.note,
        placeContentId,
        order,
      },
    });
    return { ...item, matchedPlace };
  }

  /**
   * 개별 기록 삭제 (위치 삭제 포함 — 프라이버시).
   * TR-BE-009 흡수(P2) — 완성된 여행(status=completed)의 기록은 삭제 불가(409, 여행기록 담당 설계 그대로).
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
    await this.prisma.tripItem.delete({ where: { id: itemId } });
    return { deleted: true };
  }
}
