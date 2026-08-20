/**
 * Damgil Festival preprocessing / DB ingest
 *
 * Examples:
 *   npx ts-node --transpile-only scripts/preprocess-festivals.ts --region=강릉시
 *   npx ts-node --transpile-only scripts/preprocess-festivals.ts --region=강릉시 --from=20260820
 *   npx ts-node --transpile-only scripts/preprocess-festivals.ts --area=32 --sigungu=1
 */

import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';

assertNotProduction('festival:preprocess');

import { NestFactory } from '@nestjs/core';
import { RegionLevel, RegionSource } from '@prisma/client';

import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { TourApiService } from '../src/integrations/tour-api/tour-api.service';
import { evaluatePlaceCoordinate } from '../src/modules/places/place-coordinate-quality';

interface RegionTarget {
  regionId: string;
  regionName: string;
  areaCode: string;
  sigunguCode: string;
}

interface TourFestivalItem {
  contentid?: string;
  contenttypeid?: string;
  title?: string;

  addr1?: string;
  addr2?: string;

  mapx?: string | number;
  mapy?: string | number;

  eventstartdate?: string;
  eventenddate?: string;

  cat1?: string;
  cat2?: string;
  cat3?: string;

  areacode?: string;
  sigungucode?: string;

  modifiedtime?: string;

  [key: string]: any;
}

let prisma: PrismaService;
let tour: TourApiService;

const REQUEST_DELAY_MS = 150;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

function todayYmd(): string {
  const now = new Date();

  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');

  return `${year}${month}${day}`;
}

function parseCoordinate(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const text = String(value).trim();

  if (!text) {
    return null;
  }

  const parsed = Number(text);

  return Number.isFinite(parsed) ? parsed : null;
}

function parseTourDate(value?: string): Date | null {
  if (!value) {
    return null;
  }

  const text = String(value).trim();

  if (!/^\d{8}$/.test(text)) {
    return null;
  }

  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(4, 6));
  const day = Number(text.slice(6, 8));

  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return date;
}

async function resolveTarget(
  args: Record<string, string>,
): Promise<RegionTarget> {
  if (args.region) {
    const matches = await prisma.region.findMany({
      where: {
        level: RegionLevel.sgg,
        name: args.region,
      },
      select: {
        id: true,
        name: true,
      },
    });

    if (matches.length === 0) {
      throw new Error(
        `지역 "${args.region}"을 찾지 못했습니다. 먼저 region 전처리를 확인하세요.`,
      );
    }

    if (matches.length > 1) {
      throw new Error(
        `지역명 "${args.region}"이 ${matches.length}개로 중복됩니다. ` +
          `--area=... --sigungu=... 로 지정하세요.`,
      );
    }

    const region = matches[0];

    const mappings = await prisma.regionExternalMapping.findMany({
      where: {
        regionId: region.id,
        source: RegionSource.tour,
      },
      select: {
        externalCode: true,
      },
    });

    const tourMapping = mappings.find((row) =>
      row.externalCode.includes('_'),
    );

    if (!tourMapping) {
      throw new Error(
        `"${args.region}"의 TourAPI 시군구 매핑을 찾지 못했습니다.`,
      );
    }

    const [areaCode, sigunguCode] =
      tourMapping.externalCode.split('_');

    return {
      regionId: region.id,
      regionName: region.name,
      areaCode,
      sigunguCode,
    };
  }

  if (args.area && args.sigungu) {
    const externalCode = `${args.area}_${args.sigungu}`;

    const mapping =
      await prisma.regionExternalMapping.findUnique({
        where: {
          source_externalCode: {
            source: RegionSource.tour,
            externalCode,
          },
        },
        select: {
          regionId: true,
        },
      });

    if (!mapping) {
      throw new Error(
        `TourAPI 지역 매핑 ${externalCode}를 찾지 못했습니다.`,
      );
    }

    const region = await prisma.region.findUnique({
      where: {
        id: mapping.regionId,
      },
      select: {
        id: true,
        name: true,
      },
    });

    if (!region) {
      throw new Error(
        `Region ${mapping.regionId}을 찾지 못했습니다.`,
      );
    }

    return {
      regionId: region.id,
      regionName: region.name,
      areaCode: args.area,
      sigunguCode: args.sigungu,
    };
  }

  throw new Error(
    '대상 지역을 지정해야 합니다. ' +
      '예: --region=강릉시 또는 --area=32 --sigungu=1',
  );
}

async function fetchFestivalPage(
  target: RegionTarget,
  eventStartDate: string,
  pageNo: number,
  rows: number,
) {
  return tour.call('searchFestival2', {
    numOfRows: String(rows),
    pageNo: String(pageNo),
    arrange: 'A',

    eventStartDate,

    areaCode: target.areaCode,
    sigunguCode: target.sigunguCode,
  });
}

async function fetchAllFestivals(
  target: RegionTarget,
  eventStartDate: string,
  rows: number,
): Promise<TourFestivalItem[]> {
  const merged: TourFestivalItem[] = [];
  const seen = new Set<string>();

  let pageNo = 1;

  while (true) {
    const result = await fetchFestivalPage(
      target,
      eventStartDate,
      pageNo,
      rows,
    );

    const items = (result.items ?? []) as TourFestivalItem[];
    const totalCount = Number(result.totalCount ?? 0);

    console.log(
      `page=${pageNo} / items=${items.length} / total=${totalCount}`,
    );

    for (const item of items) {
      const externalId = String(item.contentid ?? '').trim();

      if (!externalId || seen.has(externalId)) {
        continue;
      }

      seen.add(externalId);
      merged.push(item);
    }

    if (
      items.length === 0 ||
      pageNo * rows >= totalCount
    ) {
      break;
    }

    pageNo += 1;

    await sleep(REQUEST_DELAY_MS);
  }

  return merged;
}

async function ingestFestival(
  target: RegionTarget,
  items: TourFestivalItem[],
) {
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let excluded = 0;

  const statusCount = new Map<string, number>();

  for (const item of items) {
    const externalId = String(item.contentid ?? '').trim();
    const name = String(item.title ?? '').trim();

    if (!externalId || !name) {
      skipped += 1;
      continue;
    }

    const lat = parseCoordinate(item.mapy);
    const lng = parseCoordinate(item.mapx);

    const coordinateQuality =
      evaluatePlaceCoordinate(lat, lng);

    const currentStatus =
      coordinateQuality.status;

    statusCount.set(
      currentStatus,
      (statusCount.get(currentStatus) ?? 0) + 1,
    );

    if (!coordinateQuality.isSearchable) {
      excluded += 1;
    }

    const eventStartDate =
      parseTourDate(item.eventstartdate);

    const eventEndDate =
      parseTourDate(item.eventenddate);

    const existing =
      await prisma.festival.findUnique({
        where: {
          externalId,
        },
        select: {
          id: true,
        },
      });

    const now = new Date();

    await prisma.festival.upsert({
      where: {
        externalId,
      },

      create: {
        id: `festival:${externalId}`,

        source: 'TourAPI',
        externalId,

        name,

        address:
          String(item.addr1 ?? '').trim() || null,

        regionId: target.regionId,

        lat,
        lng,

        eventStartDate,
        eventEndDate,

        cat1:
          String(item.cat1 ?? '').trim() || null,

        cat2:
          String(item.cat2 ?? '').trim() || null,

        cat3:
          String(item.cat3 ?? '').trim() || null,

        coordinateStatus:
          coordinateQuality.status,

        isSearchable:
          coordinateQuality.isSearchable,

        excludeReason:
          coordinateQuality.isSearchable
            ? null
            : `COORDINATE_${coordinateQuality.status}`,

        lastSyncedAt: now,
        lastSeenAt: now,
      },

      update: {
        name,

        address:
          String(item.addr1 ?? '').trim() || null,

        regionId: target.regionId,

        lat,
        lng,

        eventStartDate,
        eventEndDate,

        cat1:
          String(item.cat1 ?? '').trim() || null,

        cat2:
          String(item.cat2 ?? '').trim() || null,

        cat3:
          String(item.cat3 ?? '').trim() || null,

        coordinateStatus:
          coordinateQuality.status,

        isSearchable:
          coordinateQuality.isSearchable,

        excludeReason:
          coordinateQuality.isSearchable
            ? null
            : `COORDINATE_${coordinateQuality.status}`,

        lastSyncedAt: now,
        lastSeenAt: now,
      },
    });

    if (existing) {
      updated += 1;
    } else {
      created += 1;
    }
  }

  return {
    created,
    updated,
    skipped,
    excluded,
    statusCount,
  };
}

async function printRegionSummary(
  target: RegionTarget,
) {
  const [
    total,
    searchable,
    excluded,
    noStartDate,
    noEndDate,
  ] = await Promise.all([
    prisma.festival.count({
      where: {
        regionId: target.regionId,
      },
    }),

    prisma.festival.count({
      where: {
        regionId: target.regionId,
        isSearchable: true,
      },
    }),

    prisma.festival.count({
      where: {
        regionId: target.regionId,
        isSearchable: false,
      },
    }),

    prisma.festival.count({
      where: {
        regionId: target.regionId,
        eventStartDate: null,
      },
    }),

    prisma.festival.count({
      where: {
        regionId: target.regionId,
        eventEndDate: null,
      },
    }),
  ]);

  console.log('\n[DB 지역 요약]');
  console.log(`전체 Festival: ${total}건`);
  console.log(`검색 가능: ${searchable}건`);
  console.log(`검색 제외: ${excluded}건`);
  console.log(`시작일 없음: ${noStartDate}건`);
  console.log(`종료일 없음: ${noEndDate}건`);
}

async function main() {
  const args = parseArgs();

  const from =
    args.from?.trim() || todayYmd();

  if (!/^\d{8}$/.test(from)) {
    throw new Error(
      `--from은 YYYYMMDD 형식이어야 합니다. 현재 값=${from}`,
    );
  }

  const rows =
    Number(args.rows ?? '100');

  if (
    !Number.isInteger(rows) ||
    rows < 1 ||
    rows > 1000
  ) {
    throw new Error(
      `--rows는 1~1000 정수여야 합니다. 현재 값=${args.rows}`,
    );
  }

  const target = await resolveTarget(args);

  console.log('=== Damgil Festival preprocessing ===');

  console.log(
    `target=${target.regionName} / ` +
      `regionId=${target.regionId} / ` +
      `tour=${target.areaCode}_${target.sigunguCode}`,
  );

  console.log(
    `eventStartDate=${from} / rows=${rows}`,
  );

  const items = await fetchAllFestivals(
    target,
    from,
    rows,
  );

  console.log(
    `\nTourAPI 고유 Festival: ${items.length}건`,
  );

  const result = await ingestFestival(
    target,
    items,
  );

  console.log('\n[적재 결과]');
  console.log(`created=${result.created}`);
  console.log(`updated=${result.updated}`);
  console.log(`skipped=${result.skipped}`);
  console.log(`excluded=${result.excluded}`);

  console.log('\n[좌표 품질]');

  for (const [status, count] of result.statusCount) {
    console.log(`${status}: ${count}건`);
  }

  await printRegionSummary(target);

  console.log('\n완료');
}

async function bootstrap() {
  const app =
    await NestFactory.createApplicationContext(
      AppModule,
      {
        logger: ['error', 'warn'],
      },
    );

  prisma = app.get(PrismaService);
  tour = app.get(TourApiService);

  try {
    await main();
  } finally {
    await app.close();
  }
}

bootstrap().catch((error) => {
  console.error(error);
  process.exit(1);
});