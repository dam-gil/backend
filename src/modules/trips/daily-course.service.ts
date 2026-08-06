import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * TR-BE-012/TR-DATA-008 흡수(P5) — 일자별 코스(저장 방식). 기록 추가/삭제/위치확정 시점마다
 * 호출돼서 trip_daily_courses를 전체 재계산(delete-then-insert)한다(여행기록 담당 dailyCourse.service.js
 * 그대로 이식). 위치가 확정 안 된 기록(placeContentId도 confirmedPlaceContentId도 없음)은 코스에서
 * 제외. place 스냅샷은 PlaceCache 참조(P4와 동일 원칙 — 여행기록 담당의 로컬 places 스텁 대신).
 */
@Injectable()
export class DailyCourseService {
  constructor(private readonly prisma: PrismaService) {}

  async recompute(tripId: bigint): Promise<void> {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { startDate: true } });
    if (!trip?.startDate) return; // 시작일 없으면 day_number 계산 불가 — 조용히 스킵(콜드스타트 관용)

    const items = await this.prisma.tripItem.findMany({
      where: { tripId, isExcluded: false },
      orderBy: [{ capturedAt: 'asc' }, { order: 'asc' }],
    });

    const dayCounters = new Map<number, number>();
    const rows: {
      tripId: bigint;
      dayNumber: number;
      tripItemId: bigint;
      placeContentId: string;
      placeNameSnapshot: string | null;
      visitOrder: number;
      lat: number | null;
      lng: number | null;
    }[] = [];

    for (const item of items) {
      const placeContentId = item.confirmedPlaceContentId ?? item.placeContentId;
      if (!placeContentId) continue; // 위치 미확정 기록은 코스에서 제외(여행기록 담당 설계 그대로)

      const dayNumber = Math.floor((item.capturedAt.getTime() - trip.startDate.getTime()) / MS_PER_DAY) + 1;
      const visitOrder = (dayCounters.get(dayNumber) ?? 0) + 1;
      dayCounters.set(dayNumber, visitOrder);

      const place = await this.prisma.placeCache.findUnique({
        where: { contentId: placeContentId },
        select: { title: true, lat: true, lng: true },
      });

      rows.push({
        tripId,
        dayNumber,
        tripItemId: item.id,
        placeContentId,
        placeNameSnapshot: place?.title ?? null,
        visitOrder,
        lat: place?.lat ?? item.lat ?? null,
        lng: place?.lng ?? item.lng ?? null,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.tripDailyCourse.deleteMany({ where: { tripId } });
      if (rows.length) await tx.tripDailyCourse.createMany({ data: rows });
    });
  }

  /** day 지정 시 해당 일자만, 없으면 전체를 day_number별로 그룹핑해 반환. */
  async get(tripId: bigint, day?: number) {
    const rows = await this.prisma.tripDailyCourse.findMany({
      where: { tripId, ...(day != null ? { dayNumber: day } : {}) },
      orderBy: [{ dayNumber: 'asc' }, { visitOrder: 'asc' }],
    });
    const grouped: Record<number, typeof rows> = {};
    for (const row of rows) {
      (grouped[row.dayNumber] ??= []).push(row);
    }
    return grouped;
  }
}
