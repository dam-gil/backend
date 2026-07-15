import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Visibility } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PlacesService } from '../places/places.service';
import { AddTripItemDto, CreateTripDto, UpdateTripDto } from './dto/trip.dto';

@Injectable()
export class TripsService {
  private readonly logger = new Logger(TripsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly places: PlacesService,
  ) {}

  /** 소유권 확인 — 없거나 남의 여행이면 404(존재 노출 방지) */
  private async ownedTrip(userId: bigint, tripId: bigint) {
    const trip = await this.prisma.trip.findFirst({ where: { id: tripId, userId } });
    if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });
    return trip;
  }

  /** 여행 Start (공개로 시작하면 publishedAt 세팅 → 공개 피드 노출) */
  create(userId: bigint, dto: CreateTripDto) {
    const publishAt = dto.visibility === 'public' ? new Date() : undefined;
    return this.prisma.trip.create({
      data: {
        userId,
        title: dto.title,
        ...(dto.visibility ? { visibility: dto.visibility } : {}),
        ...(publishAt ? { publishedAt: publishAt } : {}),
      },
    });
  }

  /** 여행 END */
  async end(userId: bigint, tripId: bigint) {
    await this.ownedTrip(userId, tripId);
    return this.prisma.trip.update({ where: { id: tripId }, data: { endedAt: new Date() } });
  }

  /** 내 여행 목록 (최근 시작순) */
  list(userId: bigint) {
    return this.prisma.trip.findMany({ where: { userId }, orderBy: { startedAt: 'desc' } });
  }

  /** 타임라인 — 여행 + 기록(촬영시각 오름차순) */
  async timeline(userId: bigint, tripId: bigint) {
    const trip = await this.ownedTrip(userId, tripId);
    const items = await this.prisma.tripItem.findMany({
      where: { tripId },
      orderBy: { capturedAt: 'asc' },
    });
    return { ...trip, items };
  }

  async update(userId: bigint, tripId: bigint, dto: UpdateTripDto) {
    const trip = await this.ownedTrip(userId, tripId);
    // 공개 전환 시 publishedAt(공개 피드 정렬 기준) 세팅, 비공개 전환 시 제거.
    const data: { title?: string; visibility?: Visibility; publishedAt?: Date | null } = { ...dto };
    if (dto.visibility === 'public' && trip.visibility !== 'public') data.publishedAt = new Date();
    if (dto.visibility === 'private') data.publishedAt = null;
    return this.prisma.trip.update({ where: { id: tripId }, data });
  }

  async remove(userId: bigint, tripId: bigint) {
    await this.ownedTrip(userId, tripId);
    // 현재 스키마는 스칼라 FK(관계 미정의)라 DB 레벨 cascade 없음 → 기록을 명시적으로 함께 삭제.
    await this.prisma.$transaction([
      this.prisma.tripItem.deleteMany({ where: { tripId } }),
      this.prisma.trip.delete({ where: { id: tripId } }),
    ]);
    return { deleted: true };
  }

  /**
   * 기록 추가 + 위치 자동 장소매칭.
   * lat/lng 있으면 locationBasedList2(B2)로 반경 500m 최근접 관광지를 placeContentId 로 태깅.
   */
  async addItem(userId: bigint, tripId: bigint, dto: AddTripItemDto) {
    await this.ownedTrip(userId, tripId);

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
      },
    });
    return { ...item, matchedPlace };
  }

  /** 개별 기록 삭제 (위치 삭제 포함 — 프라이버시) */
  async removeItem(userId: bigint, tripId: bigint, itemId: bigint) {
    await this.ownedTrip(userId, tripId);
    const item = await this.prisma.tripItem.findFirst({ where: { id: itemId, tripId } });
    if (!item) throw new NotFoundException({ code: 'NOT_FOUND', message: '기록을 찾을 수 없음' });
    await this.prisma.tripItem.delete({ where: { id: itemId } });
    return { deleted: true };
  }
}
