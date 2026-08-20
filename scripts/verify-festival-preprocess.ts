import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';

assertNotProduction('festival:verify');

import { NestFactory } from '@nestjs/core';
import { RegionLevel } from '@prisma/client';

import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { evaluatePlaceCoordinate } from '../src/modules/places/place-coordinate-quality';

function parseArgs(): Record<string, string> {
  const out: Record<string, string> = {};

  for (const arg of process.argv.slice(2)) {
    const matched = arg.match(/^--([^=]+)(?:=(.*))?$/);

    if (matched) {
      out[matched[1]] = matched[2] ?? 'true';
    }
  }

  return out;
}

let pass = 0;
let fail = 0;

function check(
  label: string,
  ok: boolean,
  detail?: string,
) {
  console.log(
    `${ok ? '✅ PASS' : '❌ FAIL'} - ${label}` +
      (detail ? ` (${detail})` : ''),
  );

  if (ok) {
    pass += 1;
  } else {
    fail += 1;
  }
}

async function main(
  prisma: PrismaService,
) {
  const args = parseArgs();

  const regionName = args.region?.trim();

  if (!regionName) {
    throw new Error(
      '지역을 지정해야 합니다. 예: --region=제주시',
    );
  }

  const regions = await prisma.region.findMany({
    where: {
      level: RegionLevel.sgg,
      name: regionName,
    },
    select: {
      id: true,
      name: true,
    },
  });

  if (regions.length === 0) {
    throw new Error(
      `지역 "${regionName}"을 찾지 못했습니다.`,
    );
  }

  if (regions.length > 1) {
    throw new Error(
      `지역 "${regionName}"이 ${regions.length}개입니다.`,
    );
  }

  const region = regions[0];

  const festivals = await prisma.festival.findMany({
    where: {
      regionId: region.id,
    },
    orderBy: {
      externalId: 'asc',
    },
  });

  console.log('=== Festival preprocess verify ===');
  console.log(
    `region=${region.name} / regionId=${region.id}`,
  );
  console.log(`Festival 총 ${festivals.length}건\n`);

  check(
    'Festival 데이터가 존재함',
    festivals.length > 0,
    `count=${festivals.length}`,
  );

  const externalIds =
    festivals.map((row) => row.externalId);

  const distinctExternalIds =
    new Set(externalIds);

  check(
    'externalId 중복 없음',
    distinctExternalIds.size === festivals.length,
    `distinct=${distinctExternalIds.size}/${festivals.length}`,
  );

  const invalidIds = festivals.filter(
    (row) =>
      row.id !== `festival:${row.externalId}`,
  );

  check(
    'Festival ID 규칙 일치',
    invalidIds.length === 0,
    `invalid=${invalidIds.length}`,
  );

  const wrongSources = festivals.filter(
    (row) => row.source !== 'TourAPI',
  );

  check(
    'source는 모두 TourAPI',
    wrongSources.length === 0,
    `invalid=${wrongSources.length}`,
  );

  const missingStartDate = festivals.filter(
    (row) => !row.eventStartDate,
  );

  check(
    '시작일 누락 없음',
    missingStartDate.length === 0,
    `missing=${missingStartDate.length}`,
  );

  const missingEndDate = festivals.filter(
    (row) => !row.eventEndDate,
  );

  check(
    '종료일 누락 없음',
    missingEndDate.length === 0,
    `missing=${missingEndDate.length}`,
  );

  const reversedDates = festivals.filter(
    (row) =>
      row.eventStartDate &&
      row.eventEndDate &&
      row.eventStartDate.getTime() >
        row.eventEndDate.getTime(),
  );

  check(
    '시작일 <= 종료일',
    reversedDates.length === 0,
    `invalid=${reversedDates.length}`,
  );

  const coordinateMismatch = festivals.filter(
    (row) => {
      const expected =
        evaluatePlaceCoordinate(
          row.lat,
          row.lng,
        );

      return (
        row.coordinateStatus !== expected.status ||
        row.isSearchable !== expected.isSearchable
      );
    },
  );

  check(
    '좌표 품질 DB 값과 공통 판정 로직 일치',
    coordinateMismatch.length === 0,
    `mismatch=${coordinateMismatch.length}`,
  );

  const searchableReasonMismatch =
    festivals.filter(
      (row) =>
        row.isSearchable &&
        row.excludeReason !== null,
    );

  check(
    '검색 가능 Festival은 excludeReason 없음',
    searchableReasonMismatch.length === 0,
    `mismatch=${searchableReasonMismatch.length}`,
  );

  const excludedReasonMismatch =
    festivals.filter(
      (row) =>
        !row.isSearchable &&
        !row.excludeReason,
    );

  check(
    '검색 제외 Festival은 excludeReason 존재',
    excludedReasonMismatch.length === 0,
    `mismatch=${excludedReasonMismatch.length}`,
  );

  const searchable =
    festivals.filter(
      (row) => row.isSearchable,
    ).length;

  const excluded =
    festivals.length - searchable;

  console.log('\n[분포]');
  console.log(`검색 가능: ${searchable}건`);
  console.log(`검색 제외: ${excluded}건`);

  const statusCount =
    new Map<string, number>();

  for (const festival of festivals) {
    statusCount.set(
      festival.coordinateStatus,
      (statusCount.get(
        festival.coordinateStatus,
      ) ?? 0) + 1,
    );
  }

  for (const [status, count] of statusCount) {
    console.log(`${status}: ${count}건`);
  }

  if (coordinateMismatch.length > 0) {
    console.log('\n[좌표 품질 불일치 샘플]');

    for (
      const row of coordinateMismatch.slice(0, 10)
    ) {
      const expected =
        evaluatePlaceCoordinate(
          row.lat,
          row.lng,
        );

      console.log(
        `- [${row.externalId}] ${row.name}` +
          ` / DB=${row.coordinateStatus}/${row.isSearchable}` +
          ` / expected=${expected.status}/${expected.isSearchable}` +
          ` / lat=${row.lat}, lng=${row.lng}`,
      );
    }
  }

  console.log(
    `\n${pass}/${pass + fail} 통과`,
  );

  if (fail > 0) {
    process.exitCode = 1;
  }
}

async function bootstrap() {
  const app =
    await NestFactory.createApplicationContext(
      AppModule,
      {
        logger: ['error', 'warn'],
      },
    );

  const prisma = app.get(PrismaService);

  try {
    await main(prisma);
  } finally {
    await app.close();
  }
}

bootstrap().catch((error) => {
  console.error(error);
  process.exit(1);
});