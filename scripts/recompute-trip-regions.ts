/**
 * 다이어리 지역 태깅(`trip_regions`) 백필 — 2026-09-19.
 *
 * 왜 필요한가: `trip_regions` 쓰기 경로가 **생성 시 CreateTripDto.regionIds 한 곳뿐**이었고,
 * 클라이언트가 그 값을 보내지 않아 운영 실측 **0행**이었다. 그 결과
 *   - `GET /search/diaries?regionId=...`  → 지역 필터가 항상 0건
 *   - 공개 상세의 `regionIds`            → 항상 빈 배열
 * 이제 서버가 기록 장소 주소에서 canonical 지역을 직접 도출하므로(TripRegionService), 이미 게시된
 * 다이어리도 같은 로직으로 한 번 재계산해 준다.
 *
 * 멱등: TripRegionService.recompute() 자체가 "현재 확정 장소에서 다시 도출해 교체" 라서 몇 번
 * 돌려도 결과가 같다. 이미 값이 맞는 다이어리는 쓰기가 아예 안 나간다.
 *
 * 매칭 실패는 **null 로 남긴다**(#52 축제 백필과 같은 원칙) — 추측해서 엉뚱한 지역을 박는 게
 * 빈 값보다 나쁘다. 실패 사유를 토큰별로 집계해 출력하므로 무엇을 손봐야 할지 바로 보인다.
 *
 * 실행:  npm run trip-regions:recompute            (공개·게시된 것만 — 기본)
 *        npm run trip-regions:recompute -- --all   (삭제 안 된 전체)
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
// 운영에서도 돌려야 하는 1회성 백필이라 --force-production 을 요구한다(가드를 걷어내지 않는다).
assertNotProduction('trip-regions:recompute', { allowProduction: process.argv.includes('--force-production') });
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { TripRegionService } from '../src/modules/trips/trip-region.service';
import { buildRegionIndex, matchAddressRegion } from '../src/modules/regions/address-region';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };

async function main() {
  const all = process.argv.includes('--all');
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
  await app.init();
  const prisma = app.get(PrismaService);
  const tripRegion = app.get(TripRegionService);

  const trips = await prisma.trip.findMany({
    where: all
      ? { isDeleted: false }
      : { isDeleted: false, visibility: 'public', status: 'completed', publishedAt: { not: null } },
    select: { id: true, title: true },
    orderBy: { id: 'asc' },
  });
  console.log(`대상 ${trips.length}건 (${all ? '삭제 안 된 전체' : '공개·게시된 것만'})\n`);

  // 실패 사유 집계용 — recompute() 는 건수만 돌려주므로, 어떤 주소가 왜 실패했는지는 여기서 따로 본다.
  const regionRows = await prisma.region.findMany({ select: { id: true, level: true, name: true, parentId: true } });
  const index = buildRegionIndex(regionRows);
  const failureTokens = new Map<string, number>();

  let changed = 0, unchanged = 0, empty = 0;

  for (const trip of trips) {
    const before = (await prisma.tripRegion.findMany({ where: { tripId: trip.id }, select: { regionId: true } }))
      .map((r) => r.regionId)
      .sort();

    const { regionIds, unmatchedPlaces } = await tripRegion.recompute(trip.id);

    // 실패 사유 집계 — 확정 장소의 주소를 직접 다시 훑는다(recompute 와 같은 입력).
    const items = await prisma.tripItem.findMany({
      where: { tripId: trip.id, isExcluded: false },
      select: { placeContentId: true, confirmedPlaceContentId: true },
    });
    const placeIds = [...new Set(items.map((i) => i.confirmedPlaceContentId ?? i.placeContentId).filter((v): v is string => !!v))];
    if (placeIds.length) {
      const places = await prisma.placeCache.findMany({ where: { contentId: { in: placeIds } }, select: { contentId: true, addr1: true } });
      for (const id of placeIds) {
        const p = places.find((x) => x.contentId === id);
        if (!p) {
          const t = 'place-not-cached';
          failureTokens.set(t, (failureTokens.get(t) ?? 0) + 1);
          continue;
        }
        const m = matchAddressRegion(p.addr1, index);
        if (!m.matched) {
          const t = `${m.reason} ${m.sidoToken ?? '-'} ${m.sggToken ?? '-'}`;
          failureTokens.set(t, (failureTokens.get(t) ?? 0) + 1);
        }
      }
    }

    const same = JSON.stringify(before) === JSON.stringify(regionIds);
    if (!regionIds.length) empty++;
    if (same) unchanged++;
    else changed++;

    const mark = same ? '=' : '→';
    console.log(
      `  trip ${String(trip.id).padStart(4)} ${mark} [${regionIds.join(',') || '(없음)'}]` +
        (same ? '' : `  (전: [${before.join(',') || '없음'}])`) +
        (unmatchedPlaces ? `  미매칭장소 ${unmatchedPlaces}` : ''),
    );
  }

  console.log(`\n변경 ${changed} / 무변경 ${unchanged} / 지역없음 ${empty}`);
  if (failureTokens.size) {
    console.log('\n매칭 실패(그 장소만 건너뜀 — 지역은 추측하지 않는다)');
    for (const [token, count] of [...failureTokens].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${String(count).padStart(3)}건  ${token}`);
    }
  }

  await app.close();
  process.exit(0);
}

void main().catch((e) => {
  console.error('실패:', (e as Error).message);
  process.exit(1);
});
