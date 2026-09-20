/**
 * 축제 sync 가 regionId 를 훼손하지 않는지 + 이미지 URL 정규화 검증.
 *
 * 왜 필요한가(2026-09-20 운영 사고): preprocess-festivals 의 upsert 가 create/update 양쪽에서
 * `regionId: target.regionId || null` 을 썼는데, 주 사용처인 --nationwide 는 target.regionId 가
 * 빈 문자열이라 **매 sync 마다 모든 행의 regionId 를 NULL 로 덮어썼다**. 주간 cron(토 19:30)이
 * backfill-festival-region 이 채워둔 canonical regionId 를 매주 지워온 것이다.
 *
 * 결과: festivals 321건 중 regionId 가 남은 건 26건뿐이었고, 그 26건은 전부 "TourAPI 응답에
 * 안 잡혀 sync 가 손대지 못한" 행이라 이미지도 없었다 → regionId 와 firstImage 의 교집합이
 * 0건이 되어 `GET /search/festivals?regionId=...` 는 **항상 imageUrl:null 만** 돌려줬다.
 *
 * 그래서 여기서 고정하는 계약은 두 가지다:
 *   ① sync 는 regionId 를 절대 안 건드린다(기존 값 보존, 신규는 NULL 로 두고 backfill 이 채움)
 *   ② firstimage 가 http 면 https 로 올린다(앱 mixed content 차단 방지)
 *
 * TourAPI 를 부르지 않는다 — ingestFestival() 에 합성 item 을 직접 넘겨 **운영과 똑같은 upsert
 * 코드 경로**를 탄다. 좌표를 비워 Kakao 지역보강도 안 탄다(외부 호출 0회).
 *
 * 사용법 (backend/, dev-db 필요): npm run festival-sync:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('festival-sync:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import { NestFactory } from '@nestjs/core';
import { RegionLevel } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { TourApiService } from '../src/integrations/tour-api/tour-api.service';
import { AdministrativeRegionEnrichmentService } from '../src/modules/regions/administrative-region-enrichment.service';
import {
  ingestFestival,
  normalizeFestivalImage,
  NATIONWIDE_TARGET,
  __setFestivalSyncDepsForVerify,
  type TourFestivalItem,
} from './preprocess-festivals';

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

const EXISTING_ID = '9900001'; // 이미 regionId 가 채워진 행(backfill 이 채운 상태를 모사)
const NEW_ID = '9900002';      // sync 가 처음 만드는 행
const HTTP_ID = '9900003';     // firstimage 가 http 로 오는 행
const THUMB_ID = '9900004';    // firstimage 가 비고 firstimage2 만 오는 행
const IDS = [EXISTING_ID, NEW_ID, HTTP_ID, THUMB_ID];
const REGION_ID = 'sgg:9_9'; // 검증 전용 Region(실지역과 안 겹치게)

/** 좌표를 비워 Kakao 지역보강을 안 타게 한다(외부 호출 0회). */
function item(contentid: string, extra: Partial<TourFestivalItem> = {}): TourFestivalItem {
  return {
    contentid,
    contenttypeid: '15',
    title: `검증축제${contentid}`,
    addr1: '서울특별시 강남구 테스트로 1',
    eventstartdate: '20260901',
    eventenddate: '20261231',
    ...extra,
  };
}

async function main(prisma: PrismaService) {
  // Region 도 자체 fixture 로 만든다 — regions:seed 에 의존하면 시드 상태에 따라 결과가 흔들린다.
  const region = await prisma.region.upsert({
    where: { id: REGION_ID },
    create: { id: REGION_ID, level: RegionLevel.sgg, name: '검증구' },
    update: { name: '검증구' },
  });

  await prisma.festival.deleteMany({ where: { externalId: { in: IDS } } });
  await prisma.festival.create({
    data: {
      id: `festival:${EXISTING_ID}`,
      externalId: EXISTING_ID,
      name: '검증축제-기존',
      regionId: region.id,
      firstImage: null,
    },
  });

  // ── 운영과 동일한 upsert 경로 실행 ──
  await ingestFestival(NATIONWIDE_TARGET, [
    item(EXISTING_ID, { firstimage: 'https://tong.visitkorea.or.kr/cms/resource/11/1_image2_1.jpg' }),
    item(NEW_ID, { firstimage: 'https://tong.visitkorea.or.kr/cms/resource/22/2_image2_1.jpg' }),
    item(HTTP_ID, { firstimage: 'http://tong.visitkorea.or.kr/cms/resource/33/3_image2_1.png' }),
    item(THUMB_ID, { firstimage: '', firstimage2: 'http://tong.visitkorea.or.kr/cms/resource/44/4_image2_2.jpg' }),
  ]);

  const rows = Object.fromEntries(
    (await prisma.festival.findMany({ where: { externalId: { in: IDS } } })).map((r) => [r.externalId, r]),
  );

  // ① 핵심 회귀 — sync 가 기존 regionId 를 보존하는가
  check(
    'sync 는 기존 regionId 를 보존한다(NULL 로 덮지 않음)',
    rows[EXISTING_ID]?.regionId === region.id,
    `regionId=${rows[EXISTING_ID]?.regionId} (기대 ${region.id})`,
  );
  check(
    'regionId 를 가진 행도 이미지를 받는다(regionId ∩ firstImage ≠ ∅)',
    rows[EXISTING_ID]?.regionId != null && rows[EXISTING_ID]?.firstImage != null,
    `regionId=${rows[EXISTING_ID]?.regionId} firstImage=${rows[EXISTING_ID]?.firstImage}`,
  );
  check(
    '신규 행의 regionId 는 NULL(backfill 이 채울 몫)',
    rows[NEW_ID]?.regionId === null,
    `regionId=${rows[NEW_ID]?.regionId}`,
  );

  // ② 이미지 URL 정규화
  check(
    'http 이미지는 https 로 승격된다',
    rows[HTTP_ID]?.firstImage === 'https://tong.visitkorea.or.kr/cms/resource/33/3_image2_1.png',
    `firstImage=${rows[HTTP_ID]?.firstImage}`,
  );
  check(
    'firstimage 가 비면 firstimage2 로 폴백(+https 승격)',
    rows[THUMB_ID]?.firstImage === 'https://tong.visitkorea.or.kr/cms/resource/44/4_image2_2.jpg',
    `firstImage=${rows[THUMB_ID]?.firstImage}`,
  );
  check('https 는 그대로 둔다', rows[NEW_ID]?.firstImage?.startsWith('https://') === true, `${rows[NEW_ID]?.firstImage}`);

  // 순수 함수 경계값
  check('이미지가 아예 없으면 null', normalizeFestivalImage({ contentid: 'x' }) === null);
  check(
    '다른 호스트의 http 는 건드리지 않는다(https 미지원 호스트 보호)',
    normalizeFestivalImage({ contentid: 'x', firstimage: 'http://example.com/a.jpg' }) === 'http://example.com/a.jpg',
  );

  await prisma.festival.deleteMany({ where: { externalId: { in: IDS } } });
  await prisma.region.deleteMany({ where: { id: REGION_ID } });
  console.log(`\n${pass}/${pass + fail} 통과`);
  if (fail > 0) process.exitCode = 1;
}

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);
  __setFestivalSyncDepsForVerify({
    prisma,
    tour: app.get(TourApiService),
    administrativeRegionEnrichment: app.get(AdministrativeRegionEnrichmentService),
  });
  try {
    await main(prisma);
  } finally {
    await app.close();
  }
}

bootstrap().catch((e) => {
  console.error(e);
  process.exit(1);
});
