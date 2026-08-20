import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';

assertNotProduction('place-coordinate-quality:backfill');

import { PrismaClient, PlaceCoordinateStatus } from '@prisma/client';
import { evaluatePlaceCoordinate } from '../src/modules/places/place-coordinate-quality';

const prisma = new PrismaClient({
  datasourceUrl: `${process.env.DATABASE_URL}&pgbouncer=true`,
});

type StatusCount = Record<PlaceCoordinateStatus, number>;

function emptyStatusCount(): StatusCount {
  return {
    UNKNOWN: 0,
    VALID: 0,
    MISSING_COORDINATE: 0,
    ZERO_COORDINATE: 0,
    OUT_OF_RANGE: 0,
    SWAPPED_SUSPECTED: 0,
  };
}

async function main() {
  console.log('=== Place coordinate quality backfill ===');

  const places = await prisma.place.findMany({
    select: {
      id: true,
      title: true,
      lat: true,
      lng: true,
      coordinateStatus: true,
      isSearchable: true,
      externalSource: true,
      externalPlaceId: true,
      regionId: true,
    },
    orderBy: { id: 'asc' },
  });

  const statusCounts = emptyStatusCount();
  let changed = 0;
  let unchanged = 0;

  const invalidSamples: Array<{
    id: string;
    title: string;
    source: string;
    externalPlaceId: string;
    status: PlaceCoordinateStatus;
    lat: number | null;
    lng: number | null;
    regionId: string | null;
  }> = [];

  for (const place of places) {
    const quality = evaluatePlaceCoordinate(place.lat, place.lng);
    statusCounts[quality.status] += 1;

    const needsUpdate =
      place.coordinateStatus !== quality.status ||
      place.isSearchable !== quality.isSearchable;

    if (needsUpdate) {
      await prisma.place.update({
        where: { id: place.id },
        data: {
          coordinateStatus: quality.status,
          isSearchable: quality.isSearchable,
        },
      });
      changed += 1;
    } else {
      unchanged += 1;
    }

    if (
      quality.status !== PlaceCoordinateStatus.VALID &&
      invalidSamples.length < 20
    ) {
      invalidSamples.push({
        id: place.id,
        title: place.title,
        source: String(place.externalSource),
        externalPlaceId: place.externalPlaceId,
        status: quality.status,
        lat: place.lat,
        lng: place.lng,
        regionId: place.regionId,
      });
    }
  }

  console.log(`총 Place: ${places.length}건`);
  console.log(`변경: ${changed}건 / 유지: ${unchanged}건`);

  console.log('\n[좌표 품질 분포]');
  for (const status of Object.values(PlaceCoordinateStatus)) {
    console.log(`  ${status}: ${statusCounts[status]}건`);
  }

  const searchable = await prisma.place.count({
    where: { isSearchable: true },
  });
  const excluded = await prisma.place.count({
    where: { isSearchable: false },
  });

  console.log(`\n검색 가능: ${searchable}건`);
  console.log(`검색 제외: ${excluded}건`);

  if (invalidSamples.length > 0) {
    console.log('\n[검색 제외 샘플]');
    for (const sample of invalidSamples) {
      console.log(
        `  - [${sample.source}:${sample.externalPlaceId}] ${sample.title} / ${sample.status} / lat=${sample.lat ?? 'null'}, lng=${sample.lng ?? 'null'} / regionId=${sample.regionId ?? 'null'}`,
      );
    }
  }

  console.log('\n완료');
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());