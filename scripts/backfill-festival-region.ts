/**
 * 축제 `regionId` 백필 — 주소에서 canonical `Region`(sgg) 을 파생해 채운다.
 *
 * 왜 필요한가: festivals 264건 전부 `regionId = null` 이라 **지역 필터 3개가 전부 죽어 있다**.
 *   - GET /search/festivals?regionId=...        → 항상 0건 (regionId 완전일치 조건)
 *   - GET /festivals/db?areaCode=...            → 항상 0건 (region.mappings 경유 조건)
 *   - GET /search/regions (제주 읍면동)          → regionId 없는 행을 전부 스킵
 * 전처리(preprocess-festivals)가 TourAPI areacode 로 채우려 했는데, 축제 응답의 areacode 가
 * 비어 있어 한 건도 못 채웠다. 좌표는 있지만 역지오코딩은 외부 호출이 264번 필요하고,
 * 주소는 264건 전부 있으므로 **주소 토큰 매칭**으로 푼다.
 *
 * ⚠️ 매칭 실패는 **절대 추측하지 않고 null 로 남긴다**. 지역 필터가 "비어 있는" 것보다
 * "엉뚱한 지역이 나오는" 게 훨씬 나쁘다. 규칙과 그 안전장치는 src/modules/regions/address-region.ts 참고.
 *
 * 멱등: 같은 주소 → 같은 regionId 라 몇 번 돌려도 결과가 같다. 이미 값이 같은 행은 UPDATE 하지 않는다.
 *
 * 사용법:
 *   npm run festival-region:backfill                        # 로컬/개발
 *   npm run festival-region:backfill -- --dry-run           # 쓰기 없이 집계만
 *   npm run festival-region:backfill -- --force-production  # 운영(의도적 실행)
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';

// 운영 DB 를 대상으로 1회 돌려야 하는 보정 스크립트라, 가드를 걷어내는 대신 명시 플래그를 준
// 실행만 통과시킨다(daily-course:recompute·festivals:sync 와 같은 방식).
assertNotProduction('festival-region:backfill', {
  allowProduction: process.argv.includes('--force-production'),
});

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  buildRegionIndex,
  matchFestivalRegion,
  type MatchFailure,
  type MatchVia,
} from '../src/modules/regions/address-region';

const DRY_RUN = process.argv.includes('--dry-run');

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);

  try {
    const regions = await prisma.region.findMany({
      select: { id: true, level: true, name: true, parentId: true },
    });
    const index = buildRegionIndex(regions);
    console.log(
      `지역 마스터: sido ${index.sidoIdByName.size}개, 시군구 없는 광역단체 ${index.selfNamedSggByParentId.size}개` +
        `(${[...index.selfNamedSggByParentId.values()].join(', ') || '-'})`,
    );

    const festivals = await prisma.festival.findMany({
      select: { id: true, name: true, address: true, regionId: true },
      orderBy: { id: 'asc' },
    });

    const byVia = new Map<MatchVia, number>();
    const byFailure = new Map<MatchFailure, number>();
    // 실패는 "무슨 주소라서 못 맞혔는지"가 곧 다음 액션이라, 토큰까지 같이 센다.
    const failureTokens = new Map<string, number>();
    let updated = 0;
    let unchanged = 0;

    for (const festival of festivals) {
      const result = matchFestivalRegion(festival.address, index);

      if (!result.matched) {
        byFailure.set(result.reason, (byFailure.get(result.reason) ?? 0) + 1);
        const token = `${result.reason} ${result.sidoToken ?? '-'} ${result.sggToken ?? '-'}`;
        failureTokens.set(token, (failureTokens.get(token) ?? 0) + 1);
        // 이미 들어있는 값을 null 로 되돌리지는 않는다 — 다른 경로로 채워진 값을 지울 이유가 없다.
        continue;
      }

      byVia.set(result.via, (byVia.get(result.via) ?? 0) + 1);

      if (festival.regionId === result.regionId) {
        unchanged += 1;
        continue;
      }
      if (!DRY_RUN) {
        await prisma.festival.update({
          where: { id: festival.id },
          data: { regionId: result.regionId },
        });
      }
      updated += 1;
    }

    const matched = [...byVia.values()].reduce((a, b) => a + b, 0);

    console.log('\n매칭 경로');
    for (const via of ['sgg', 'merged-sgg', 'self-named-sgg'] as const) {
      console.log(`  ${via.padEnd(16)} ${byVia.get(via) ?? 0}건`);
    }

    if (failureTokens.size) {
      console.log('\n매칭 실패(regionId 는 null 유지)');
      for (const [token, count] of [...failureTokens].sort((a, b) => b[1] - a[1])) {
        console.log(`  ${count.toString().padStart(3)}건  ${token}`);
      }
    }

    const ambiguous = byFailure.get('ambiguous-sgg') ?? 0;
    const rate = festivals.length ? ((matched / festivals.length) * 100).toFixed(1) : '0.0';

    // 크론/로그에서 한 줄로 집을 수 있게 — 다른 운영 스크립트와 같은 형식.
    console.log(
      `\n[festival-region] matched=${matched}/${festivals.length} (${rate}%) ` +
        `updated=${updated} unchanged=${unchanged} unmatched=${festivals.length - matched} ` +
        `ambiguous=${ambiguous}${DRY_RUN ? ' (dry-run)' : ''}`,
    );
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
