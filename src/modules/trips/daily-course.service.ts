import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * 한국 표준시 오프셋. 국내 전용 서비스라 DST 가 없어 고정값으로 충분하다
 * (places.service.ts 의 kstTodayYmd() 가 같은 문제를 같은 방식으로 이미 풀고 있다 —
 *  TZ 라이브러리를 새로 들이지 않는다).
 */
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** epoch ms → "며칠째"인지의 정수 인덱스. 날짜끼리 정수로 빼려고 쓴다. */
function dayIndex(ms: number): number {
  return Math.floor(ms / MS_PER_DAY);
}

/**
 * 촬영 시각이 여행 몇 일차인지(1부터). **export 는 경계값 검증용**(scripts/verify-daily-course-kst.ts).
 *
 * ⚠️ 두 값의 타입이 달라서 예전엔 밀리초 뺄셈이 어긋났다.
 *   trips.startDate       = date(날짜만) → Prisma 가 UTC 자정으로 읽지만 의미는 "KST 날짜"다.
 *   trip_items.capturedAt = timestamp(UTC) → 실제 촬영 시각.
 * 그래서 KST 09:00 이전 촬영이 전날로 밀렸다(예: KST 08-24 08:40 = UTC 08-23T23:40 →
 * startDate 08-23 과의 차이가 0.99일이라 floor 하면 0 → 1일차). 실사용자가 겪는 버그였다.
 *
 * 고친 방식: capturedAt 만 KST 로 옮겨 "날짜 인덱스"를 뽑고, startDate(이미 KST 날짜라 오프셋을
 * 더하지 않는다)의 인덱스와 정수로 뺀다. 밀리초를 나눠 floor 하지 않으므로 자정 경계에서도 안 어긋난다.
 *
 * 여행 시작일 이전에 찍은 사진(사용자가 startDate 를 늦게 잡은 경우)은 0 이나 음수가 나오는데,
 * 그대로 두면 "0일차" 탭이 생기거나 핀이 사라지므로 1일차로 모은다.
 */
export function computeDayNumber(capturedAt: Date, startDate: Date): number {
  const raw = dayIndex(capturedAt.getTime() + KST_OFFSET_MS) - dayIndex(startDate.getTime()) + 1;
  return raw <= 0 ? 1 : raw;
}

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

      const dayNumber = computeDayNumber(item.capturedAt, trip.startDate);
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
