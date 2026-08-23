import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';

assertNotProduction('administrative-region:backfill');

import { NestFactory } from '@nestjs/core';
import { PlaceCoordinateStatus } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AdministrativeRegionEnrichmentService } from '../src/modules/regions/administrative-region-enrichment.service';

const REQUEST_DELAY_MS = 150;
const DEFAULT_BATCH_SIZE = 100;

const INVALID_COORDINATE_STATUSES: PlaceCoordinateStatus[] = [
  PlaceCoordinateStatus.MISSING_COORDINATE,
  PlaceCoordinateStatus.ZERO_COORDINATE,
  PlaceCoordinateStatus.OUT_OF_RANGE,
  PlaceCoordinateStatus.SWAPPED_SUSPECTED,
];

type BackfillTarget = 'all' | 'place' | 'festival';
type RowResult = 'enriched' | 'reused' | 'failed' | 'skipped';

interface BackfillOptions {
  target: BackfillTarget;
  regionId?: string;
  limit?: number;
  batch: number;
}

interface BackfillStats {
  target: number;
  processed: number;
  enriched: number;
  reused: number;
  failed: number;
  skipped: number;
  remaining: number;
}

interface PlaceCandidate {
  id: string;
  title: string;
}

interface FestivalCandidate {
  id: string;
  name: string;
}

let prisma: PrismaService;
let administrativeRegionEnrichment: AdministrativeRegionEnrichmentService;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(): Record<string, string> {
  const parsed: Record<string, string> = {};

  for (const arg of process.argv.slice(2)) {
    const matched = arg.match(/^--([^=]+)(?:=(.*))?$/);
    if (matched) parsed[matched[1]] = matched[2] ?? 'true';
  }

  return parsed;
}

function parsePositiveInteger(
  raw: string | undefined,
  optionName: string,
): number | undefined {
  if (raw === undefined) return undefined;

  const value = Number(raw);

  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${optionName}은 1 이상의 정수여야 합니다. 현재 값=${raw}`);
  }

  return value;
}

function parseOptions(): BackfillOptions {
  const args = parseArgs();
  const target = (args.target ?? 'all').trim().toLowerCase();

  if (target !== 'all' && target !== 'place' && target !== 'festival') {
    throw new Error(`--target은 all|place|festival 중 하나여야 합니다. 현재 값=${args.target}`);
  }

  const regionId = args.region?.trim();

  if (args.region !== undefined && (!regionId || regionId === 'true')) {
    throw new Error('--region에는 regionId를 지정해야 합니다.');
  }

  return {
    target,
    regionId,
    limit: parsePositiveInteger(args.limit, '--limit'),
    batch:
      parsePositiveInteger(args.batch, '--batch') ??
      DEFAULT_BATCH_SIZE,
  };
}

function createStats(): BackfillStats {
  return {
    target: 0,
    processed: 0,
    enriched: 0,
    reused: 0,
    failed: 0,
    skipped: 0,
    remaining: 0,
  };
}

function recordResult(
  stats: BackfillStats,
  result: RowResult,
): void {
  stats.processed += 1;
  stats[result] += 1;
}

function logFailure(
  target: 'place' | 'festival',
  id: string,
  title: string,
  error: unknown,
): void {
  const message =
    error instanceof Error
      ? error.message
      : String(error);

  console.warn(
    `[행정구역 보강 실패] target=${target} ` +
      `id=${id} title=${title} error=${message}`,
  );
}

async function processPlace(
  candidate: PlaceCandidate,
  regionId?: string,
): Promise<RowResult> {
  let enrichmentCalled = false;
  let title = candidate.title;

  try {
    const place = await prisma.place.findUnique({
      where: { id: candidate.id },
      select: {
        id: true,
        title: true,
        lat: true,
        lng: true,
        regionId: true,
        isSearchable: true,
        legalRegionCode: true,
      },
    });

    if (
      !place ||
      place.lat === null ||
      place.lng === null ||
      place.isSearchable === false ||
      (regionId !== undefined && place.regionId !== regionId)
    ) {
      return 'skipped';
    }

    title = place.title;

    if (place.legalRegionCode !== null) {
      return 'reused';
    }

    enrichmentCalled = true;
    const enrichment =
      await administrativeRegionEnrichment.enrichByCoordinate(
        place.lat,
        place.lng,
      );

    if (!enrichment) {
      throw new Error('Kakao B(법정구역) 문서 또는 code 없음');
    }

    const updateResult = await prisma.place.updateMany({
      where: {
        id: place.id,
        legalRegionCode: null,
        lat: place.lat,
        lng: place.lng,
        isSearchable: true,
        ...(regionId !== undefined ? { regionId } : {}),
      },
      data: enrichment,
    });

    if (updateResult.count === 1) {
      return 'enriched';
    }

    const latest = await prisma.place.findUnique({
      where: { id: place.id },
      select: { legalRegionCode: true },
    });

    return latest?.legalRegionCode !== null &&
      latest?.legalRegionCode !== undefined
      ? 'reused'
      : 'skipped';
  } catch (error) {
    logFailure('place', candidate.id, title, error);
    return 'failed';
  } finally {
    if (enrichmentCalled) {
      await sleep(REQUEST_DELAY_MS);
    }
  }
}

async function processFestival(
  candidate: FestivalCandidate,
  regionId?: string,
): Promise<RowResult> {
  let enrichmentCalled = false;
  let title = candidate.name;

  try {
    const festival = await prisma.festival.findUnique({
      where: { id: candidate.id },
      select: {
        id: true,
        name: true,
        lat: true,
        lng: true,
        regionId: true,
        coordinateStatus: true,
        isSearchable: true,
        legalRegionCode: true,
      },
    });

    if (
      !festival ||
      festival.lat === null ||
      festival.lng === null ||
      festival.isSearchable === false ||
      INVALID_COORDINATE_STATUSES.includes(
        festival.coordinateStatus,
      ) ||
      (regionId !== undefined && festival.regionId !== regionId)
    ) {
      return 'skipped';
    }

    title = festival.name;

    if (festival.legalRegionCode !== null) {
      return 'reused';
    }

    enrichmentCalled = true;
    const enrichment =
      await administrativeRegionEnrichment.enrichByCoordinate(
        festival.lat,
        festival.lng,
      );

    if (!enrichment) {
      throw new Error('Kakao B(법정구역) 문서 또는 code 없음');
    }

    const updateResult = await prisma.festival.updateMany({
      where: {
        id: festival.id,
        legalRegionCode: null,
        lat: festival.lat,
        lng: festival.lng,
        isSearchable: true,
        coordinateStatus: {
          notIn: INVALID_COORDINATE_STATUSES,
        },
        ...(regionId !== undefined ? { regionId } : {}),
      },
      data: enrichment,
    });

    if (updateResult.count === 1) {
      return 'enriched';
    }

    const latest = await prisma.festival.findUnique({
      where: { id: festival.id },
      select: { legalRegionCode: true },
    });

    return latest?.legalRegionCode !== null &&
      latest?.legalRegionCode !== undefined
      ? 'reused'
      : 'skipped';
  } catch (error) {
    logFailure('festival', candidate.id, title, error);
    return 'failed';
  } finally {
    if (enrichmentCalled) {
      await sleep(REQUEST_DELAY_MS);
    }
  }
}

async function backfillPlaces(
  options: BackfillOptions,
): Promise<BackfillStats> {
  const baseWhere = {
    isSearchable: true,
    lat: { not: null },
    lng: { not: null },
    legalRegionCode: null,
    ...(options.regionId !== undefined
      ? { regionId: options.regionId }
      : {}),
  };
  const stats = createStats();
  stats.target = await prisma.place.count({ where: baseWhere });

  let lastId: string | undefined;

  while (
    options.limit === undefined ||
    stats.processed < options.limit
  ) {
    const take =
      options.limit === undefined
        ? options.batch
        : Math.min(
            options.batch,
            options.limit - stats.processed,
          );

    const places = await prisma.place.findMany({
      where: {
        ...baseWhere,
        ...(lastId !== undefined
          ? { id: { gt: lastId } }
          : {}),
      },
      orderBy: { id: 'asc' },
      take,
      select: {
        id: true,
        title: true,
      },
    });

    if (places.length === 0) break;

    lastId = places[places.length - 1].id;

    for (const place of places) {
      const result = await processPlace(
        place,
        options.regionId,
      );
      recordResult(stats, result);
    }
  }

  stats.remaining = await prisma.place.count({
    where: baseWhere,
  });
  return stats;
}

async function backfillFestivals(
  options: BackfillOptions,
): Promise<BackfillStats> {
  const baseWhere = {
    isSearchable: true,
    lat: { not: null },
    lng: { not: null },
    legalRegionCode: null,
    coordinateStatus: {
      notIn: INVALID_COORDINATE_STATUSES,
    },
    ...(options.regionId !== undefined
      ? { regionId: options.regionId }
      : {}),
  };
  const stats = createStats();
  stats.target = await prisma.festival.count({
    where: baseWhere,
  });

  let lastId: string | undefined;

  while (
    options.limit === undefined ||
    stats.processed < options.limit
  ) {
    const take =
      options.limit === undefined
        ? options.batch
        : Math.min(
            options.batch,
            options.limit - stats.processed,
          );

    const festivals = await prisma.festival.findMany({
      where: {
        ...baseWhere,
        ...(lastId !== undefined
          ? { id: { gt: lastId } }
          : {}),
      },
      orderBy: { id: 'asc' },
      take,
      select: {
        id: true,
        name: true,
      },
    });

    if (festivals.length === 0) break;

    lastId = festivals[festivals.length - 1].id;

    for (const festival of festivals) {
      const result = await processFestival(
        festival,
        options.regionId,
      );
      recordResult(stats, result);
    }
  }

  stats.remaining = await prisma.festival.count({
    where: baseWhere,
  });
  return stats;
}

function combineStats(
  left: BackfillStats,
  right: BackfillStats,
): BackfillStats {
  return {
    target: left.target + right.target,
    processed: left.processed + right.processed,
    enriched: left.enriched + right.enriched,
    reused: left.reused + right.reused,
    failed: left.failed + right.failed,
    skipped: left.skipped + right.skipped,
    remaining: left.remaining + right.remaining,
  };
}

function printStats(
  label: 'Place' | 'Festival' | 'Total',
  stats: BackfillStats,
): void {
  console.log(`\n[${label}]`);
  console.log(`target=${stats.target}`);
  console.log(`processed=${stats.processed}`);
  console.log(`enriched=${stats.enriched}`);
  console.log(`reused=${stats.reused}`);
  console.log(`failed=${stats.failed}`);
  console.log(`skipped=${stats.skipped}`);
  console.log(`remaining=${stats.remaining}`);
}

async function main(): Promise<void> {
  const options = parseOptions();
  let placeStats = createStats();
  let festivalStats = createStats();

  if (options.target === 'all' || options.target === 'place') {
    placeStats = await backfillPlaces(options);
  }

  if (options.target === 'all' || options.target === 'festival') {
    festivalStats = await backfillFestivals(options);
  }

  printStats('Place', placeStats);
  printStats('Festival', festivalStats);
  printStats('Total', combineStats(placeStats, festivalStats));
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(
    AppModule,
    {
      logger: ['error', 'warn'],
    },
  );

  prisma = app.get(PrismaService);
  administrativeRegionEnrichment = app.get(
    AdministrativeRegionEnrichmentService,
  );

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
