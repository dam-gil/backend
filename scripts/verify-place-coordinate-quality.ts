import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';

assertNotProduction('place-coordinate-quality:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PlaceCoordinateStatus } from '@prisma/client';
import { PlaceMasterService } from '../src/modules/places/place-master.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { normalizeTourPlace } from '../src/modules/places/place-normalizer';

let pass = 0;
let fail = 0;

function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} - ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass += 1;
  else fail += 1;
}

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  const placeMaster = app.get(PlaceMasterService);
  const prisma = app.get(PrismaService);

  const runId = Date.now();
  const validExternalId = `verify-coordinate-valid-${runId}`;
  const invalidExternalId = `verify-coordinate-invalid-${runId}`;

  const createdPlaceIds = new Set<string>();
  const externalIds = [validExternalId, invalidExternalId];

  try {
    console.log('=== PlaceMaster coordinate quality verify ===');

    // 1) 정상 좌표 신규 생성
    const validNormalized = normalizeTourPlace(
      {
        contentid: validExternalId,
        title: `좌표검증 정상장소 ${runId}`,
        addr1: '강원특별자치도 동해시 검증로 10',
        tel: '033-900-3010',
        mapx: '129.1160',
        mapy: '37.5240',
        contenttypeid: '12',
      },
      { regionId: 'sgg:32_3' },
    );

    const validResult = await placeMaster.ensurePlace(validNormalized);
    createdPlaceIds.add(validResult.id);

    const validRow = await prisma.place.findUniqueOrThrow({
      where: { id: validResult.id },
      select: {
        coordinateStatus: true,
        isSearchable: true,
      },
    });

    check(
      '정상 좌표 신규 Place는 VALID',
      validRow.coordinateStatus === PlaceCoordinateStatus.VALID,
      `status=${validRow.coordinateStatus}`,
    );

    check(
      '정상 좌표 신규 Place는 검색 가능',
      validRow.isSearchable === true,
      `isSearchable=${validRow.isSearchable}`,
    );

    // 2) 비정상 좌표 신규 생성
    const invalidNormalized = normalizeTourPlace(
      {
        contentid: invalidExternalId,
        title: `좌표검증 비정상장소 ${runId}`,
        addr1: '강원특별자치도 동해시 검증로 20',
        tel: '033-900-3020',
        mapx: '117.9925662504',
        mapy: '19.69442748',
        contenttypeid: '12',
      },
      { regionId: 'sgg:32_3' },
    );

    const invalidResult = await placeMaster.ensurePlace(invalidNormalized);
    createdPlaceIds.add(invalidResult.id);

    const invalidRow = await prisma.place.findUniqueOrThrow({
      where: { id: invalidResult.id },
      select: {
        coordinateStatus: true,
        isSearchable: true,
      },
    });

    check(
      '대한민국 범위 밖 좌표는 OUT_OF_RANGE',
      invalidRow.coordinateStatus === PlaceCoordinateStatus.OUT_OF_RANGE,
      `status=${invalidRow.coordinateStatus}`,
    );

    check(
      'OUT_OF_RANGE Place는 검색 제외',
      invalidRow.isSearchable === false,
      `isSearchable=${invalidRow.isSearchable}`,
    );

    // 3) 같은 external ID를 정상 좌표로 재수집 → updatePlaceSnapshot 재판정
    const correctedNormalized = normalizeTourPlace(
      {
        contentid: invalidExternalId,
        title: `좌표검증 비정상장소 ${runId}`,
        addr1: '강원특별자치도 동해시 검증로 20',
        tel: '033-900-3020',
        mapx: '129.1200',
        mapy: '37.5260',
        contenttypeid: '12',
      },
      { regionId: 'sgg:32_3' },
    );

    const correctedResult = await placeMaster.ensurePlace(correctedNormalized);

    const correctedRow = await prisma.place.findUniqueOrThrow({
      where: { id: correctedResult.id },
      select: {
        coordinateStatus: true,
        isSearchable: true,
        lat: true,
        lng: true,
      },
    });

    check(
      '같은 external ID 재수집은 기존 Place를 재사용',
      correctedResult.created === false && correctedResult.id === invalidResult.id,
      `placeId=${correctedResult.id}`,
    );

    check(
      '좌표가 정상으로 수정되면 coordinateStatus도 VALID로 회복',
      correctedRow.coordinateStatus === PlaceCoordinateStatus.VALID,
      `status=${correctedRow.coordinateStatus}`,
    );

    check(
      '좌표가 정상으로 수정되면 isSearchable=true로 회복',
      correctedRow.isSearchable === true,
      `isSearchable=${correctedRow.isSearchable}, lat=${correctedRow.lat}, lng=${correctedRow.lng}`,
    );

    console.log(`\n${pass}/${pass + fail} 통과`);
  } finally {
    const placeIds = [...createdPlaceIds];

    await prisma.placeMergeCandidate.deleteMany({
      where: {
        OR: [
          { candidateExternalPlaceId: { in: externalIds } },
          ...(placeIds.length ? [{ placeId: { in: placeIds } }] : []),
        ],
      },
    });

    await prisma.placeMergeLog.deleteMany({
      where: {
        OR: [
          { mergedExternalPlaceId: { in: externalIds } },
          ...(placeIds.length ? [{ targetPlaceId: { in: placeIds } }] : []),
        ],
      },
    });

    await prisma.placeExternalLink.deleteMany({
      where: {
        OR: [
          { externalPlaceId: { in: externalIds } },
          ...(placeIds.length ? [{ placeId: { in: placeIds } }] : []),
        ],
      },
    });

    if (placeIds.length) {
      await prisma.place.deleteMany({
        where: { id: { in: placeIds } },
      });
    }

    await app.close();
  }

  if (fail > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});