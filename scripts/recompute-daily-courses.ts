/**
 * 일자별 코스(trip_daily_courses) 재계산 — dayNumber KST 수정분을 기존 데이터에 반영한다.
 *
 * 왜 필요한가: daily-course 는 **materialized** 다(TripDailyCourse 테이블에 적재하고 조회는 그
 * 테이블을 읽는다). 재계산 트리거는 addItem()/confirmItemLocation() 뿐이라, 계산식만 고치면
 * **이미 적재된 다이어리는 옛 dayNumber 를 그대로 유지**한다. 이 스크립트가 그걸 다시 굽는다.
 *
 * 로직은 재현하지 않고 DailyCourseService.recompute() 를 그대로 호출한다 — 그 안이
 * deleteMany + createMany 라 **몇 번 돌려도 같은 결과**(멱등)다.
 *
 * 사용법:
 *   npm run daily-course:recompute                      # 로컬/개발
 *   npm run daily-course:recompute -- --force-production # 운영(의도적 실행)
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';

// 운영 DB 를 대상으로도 돌려야 하는 일회성 보정 스크립트라, 가드를 걷어내는 대신
// 명시 플래그를 준 실행만 통과시킨다(축제 동기화와 같은 방식).
assertNotProduction('daily-course:recompute', {
  allowProduction: process.argv.includes('--force-production'),
});

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { DailyCourseService } from '../src/modules/trips/daily-course.service';

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);
  const dailyCourse = app.get(DailyCourseService);

  try {
    // startDate 가 없으면 recompute() 가 조용히 스킵하므로 애초에 대상에서 뺀다(로그가 깔끔해진다).
    const targets = await prisma.trip.findMany({
      where: { startDate: { not: null }, isDeleted: false },
      select: { id: true, title: true },
      orderBy: { id: 'asc' },
    });
    const skipped = await prisma.trip.count({ where: { startDate: null, isDeleted: false } });

    console.log(`대상 여행 ${targets.length}건 (startDate 없어 제외: ${skipped}건)`);

    let ok = 0;
    const failures: { tripId: string; message: string }[] = [];

    for (const trip of targets) {
      const before = await prisma.tripDailyCourse.findMany({
        where: { tripId: trip.id },
        select: { tripItemId: true, dayNumber: true },
      });
      try {
        await dailyCourse.recompute(trip.id);
        const after = await prisma.tripDailyCourse.findMany({
          where: { tripId: trip.id },
          select: { tripItemId: true, dayNumber: true },
        });
        // 어떤 항목의 일자가 실제로 바뀌었는지 보여준다(이 스크립트의 목적이 그거라서).
        // tripItemId 는 스키마상 nullable 이라 키로 쓰기 전에 걸러낸다.
        const keyOf = (id: bigint | null) => (id == null ? null : id.toString());
        const beforeByItem = new Map(
          before.flatMap((r) => {
            const k = keyOf(r.tripItemId);
            return k ? ([[k, r.dayNumber]] as [string, number][]) : [];
          }),
        );
        const moved = after.filter((r) => {
          const k = keyOf(r.tripItemId);
          return k != null && beforeByItem.get(k) !== r.dayNumber;
        });
        ok += 1;
        console.log(
          `  trip ${trip.id} "${trip.title ?? ''}" — 코스 ${before.length}건 → ${after.length}건, 일자 변경 ${moved.length}건` +
            (moved.length
              ? ` (${moved
                  .map((r) => `item ${r.tripItemId}: ${beforeByItem.get(keyOf(r.tripItemId)!) ?? '-'}일차→${r.dayNumber}일차`)
                  .join(', ')})`
              : ''),
        );
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        failures.push({ tripId: trip.id.toString(), message });
        console.error(`  trip ${trip.id} 실패: ${message}`);
      }
    }

    // 크론/로그에서 한 줄로 집을 수 있게 — 다른 운영 스크립트와 같은 형식.
    console.log(`[daily-course:recompute] trips=${targets.length} ok=${ok} failed=${failures.length} skipped=${skipped}`);
    if (failures.length) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
