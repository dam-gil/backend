/**
 * Canonical Place preprocessing verification
 *
 * Examples:
 *   npx ts-node --transpile-only scripts/verify-place-preprocess.ts --region=강릉시
 *
 * This script is read-only. It checks:
 * - target canonical Region exists
 * - Place rows were loaded for both TourAPI and Kakao
 * - coordinate quality (Korea bounds / missing / zero / swapped suspicion)
 * - category mapping coverage
 * - source/category consistency
 * - PlaceExternalLink coverage
 * - address/region-name mismatch as a warning sample
 */
import 'dotenv/config';
import {
  PlaceSource,
  PlaceStatus,
  PrismaClient,
  RegionLevel,
} from '@prisma/client';
import { assertNotProduction } from './lib/guard-not-production';

const prisma = new PrismaClient({
  datasourceUrl: `${process.env.DATABASE_URL}&pgbouncer=true`,
});

const KOREA_LAT_RANGE: [number, number] = [33.0, 39.0];
const KOREA_LNG_RANGE: [number, number] = [124.0, 132.0];

type CoordinateStatus =
  | 'VALID'
  | 'MISSING_COORDINATE'
  | 'ZERO_COORDINATE'
  | 'OUT_OF_RANGE'
  | 'SWAPPED_SUSPECTED';

function parseArgs(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const arg of process.argv.slice(2)) {
    const matched = arg.match(/^--([^=]+)(?:=(.*))?$/);
    if (matched) out[matched[1]] = matched[2] ?? 'true';
  }
  return out;
}

function inRange(value: number, range: [number, number]) {
  return value >= range[0] && value <= range[1];
}

function validateCoordinate(lat: number | null, lng: number | null): CoordinateStatus {
  if (lat === null || lng === null || Number.isNaN(lat) || Number.isNaN(lng)) {
    return 'MISSING_COORDINATE';
  }

  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) {
    return 'ZERO_COORDINATE';
  }

  if (inRange(lat, KOREA_LAT_RANGE) && inRange(lng, KOREA_LNG_RANGE)) {
    return 'VALID';
  }

  if (inRange(lng, KOREA_LAT_RANGE) && inRange(lat, KOREA_LNG_RANGE)) {
    return 'SWAPPED_SUSPECTED';
  }

  return 'OUT_OF_RANGE';
}

function maskedCoord(value: number | null) {
  return value === null ? 'null' : value.toFixed(2);
}

async function main() {
  assertNotProduction('verify-place-preprocess');

  const args = parseArgs();
  const regionName = args.region;
  if (!regionName) {
    throw new Error('지역을 지정하세요. 예: --region=강릉시');
  }

  const regions = await prisma.region.findMany({
    where: { level: RegionLevel.sgg, name: regionName },
    select: { id: true, name: true },
  });

  if (regions.length === 0) {
    throw new Error(`Region에서 "${regionName}"을 찾지 못했습니다.`);
  }
  if (regions.length > 1) {
    throw new Error(`Region에 "${regionName}"이 ${regions.length}개 있습니다. 지역명이 중복됩니다.`);
  }

  const target = regions[0];
  const places = await prisma.place.findMany({
    where: {
      regionId: target.id,
      status: PlaceStatus.ACTIVE,
    },
    select: {
      id: true,
      title: true,
      addr1: true,
      jibunAddr: true,
      lat: true,
      lng: true,
      regionId: true,
      categoryCode: true,
      externalSource: true,
      externalPlaceId: true,
    },
    orderBy: { title: 'asc' },
  });

  console.log('=== Canonical Place preprocessing verify ===');
  console.log(`target=${target.name} / regionId=${target.id} / places=${places.length}`);

  let passed = 0;
  let total = 0;
  const check = (ok: boolean, message: string) => {
    total += 1;
    if (ok) {
      passed += 1;
      console.log(`✅ PASS - ${message}`);
    } else {
      console.log(`❌ FAIL - ${message}`);
    }
  };

  check(places.length > 0, `장소가 1건 이상 존재 (${places.length}건)`);

  const tourPlaces = places.filter((p) => p.externalSource === PlaceSource.tour);
  const kakaoPlaces = places.filter((p) => p.externalSource === PlaceSource.kakao);
  check(tourPlaces.length > 0, `TourAPI Place 존재 (${tourPlaces.length}건)`);
  check(kakaoPlaces.length > 0, `Kakao Place 존재 (${kakaoPlaces.length}건)`);

  const coordinateGroups = new Map<CoordinateStatus, typeof places>();
  for (const place of places) {
    const status = validateCoordinate(place.lat, place.lng);
    const list = coordinateGroups.get(status) ?? [];
    list.push(place);
    coordinateGroups.set(status, list);
  }

  const validCount = coordinateGroups.get('VALID')?.length ?? 0;
  const invalidCount = places.length - validCount;
  const invalidRate = places.length === 0 ? 100 : (invalidCount / places.length) * 100;
  check(invalidRate <= 5, `좌표 제외율 5% 이하 (${invalidCount}/${places.length}, ${invalidRate.toFixed(2)}%)`);

  console.log('\n[좌표 상태]');
  for (const status of [
    'VALID',
    'MISSING_COORDINATE',
    'ZERO_COORDINATE',
    'OUT_OF_RANGE',
    'SWAPPED_SUSPECTED',
  ] as CoordinateStatus[]) {
    console.log(`  ${status}: ${coordinateGroups.get(status)?.length ?? 0}건`);
  }

  const invalidSamples = places
    .filter((p) => validateCoordinate(p.lat, p.lng) !== 'VALID')
    .slice(0, 5);
  if (invalidSamples.length) {
    console.log('\n[좌표 이상 샘플 - 좌표는 소수점 2자리만 출력]');
    for (const p of invalidSamples) {
      console.log(
        `  - [${p.externalSource}:${p.externalPlaceId}] ${p.title} / ${p.categoryCode} / ${validateCoordinate(p.lat, p.lng)} / lat=${maskedCoord(p.lat)}, lng=${maskedCoord(p.lng)} / addr=${p.addr1 ?? p.jibunAddr ?? '주소없음'}`,
      );
    }
  }

  const categoryCounts = new Map<string, number>();
  for (const place of places) {
    const key = String(place.categoryCode);
    categoryCounts.set(key, (categoryCounts.get(key) ?? 0) + 1);
  }

  console.log('\n[카테고리 분포]');
  for (const [category, count] of [...categoryCounts.entries()].sort()) {
    console.log(`  ${category}: ${count}건`);
  }

  const otherCount = categoryCounts.get('OTHER') ?? 0;
  check(otherCount === 0, `OTHER 미분류 0건 (현재 ${otherCount}건)`);

  const badKakaoCategory = kakaoPlaces.filter(
    (p) => !['FOOD', 'CAFE'].includes(String(p.categoryCode)),
  );
  check(
    badKakaoCategory.length === 0,
    `Kakao는 FOOD/CAFE만 사용 (위반 ${badKakaoCategory.length}건)`,
  );

  const badTourCategory = tourPlaces.filter((p) =>
    ['FOOD', 'CAFE'].includes(String(p.categoryCode)),
  );
  check(
    badTourCategory.length === 0,
    `TourAPI에 FOOD/CAFE 혼입 없음 (위반 ${badTourCategory.length}건)`,
  );

  const ids = places.map((p) => p.id);
  const links = ids.length
    ? await prisma.placeExternalLink.findMany({
        where: { placeId: { in: ids } },
        select: { placeId: true, source: true, externalPlaceId: true },
      })
    : [];

  const linkedPlaceIds = new Set(links.map((l) => l.placeId));
  const missingLinkPlaces = places.filter((p) => !linkedPlaceIds.has(p.id));
  check(
    missingLinkPlaces.length === 0,
    `PlaceExternalLink 누락 0건 (현재 ${missingLinkPlaces.length}건)`,
  );

  const sourceLinkMismatches = places.filter((place) => {
    const expectedSource = place.externalSource;
    const expectedExternalId = place.externalPlaceId;
    return !links.some(
      (link) =>
        link.placeId === place.id &&
        link.source === expectedSource &&
        link.externalPlaceId === expectedExternalId,
    );
  });
  check(
    sourceLinkMismatches.length === 0,
    `대표 외부 ID와 PlaceExternalLink 일치 (불일치 ${sourceLinkMismatches.length}건)`,
  );

  const addressMismatch = places.filter((place) => {
    const address = `${place.addr1 ?? ''} ${place.jibunAddr ?? ''}`.trim();
    return address.length > 0 && !address.includes(regionName);
  });

  console.log(`\n[지역명 주소 검증] 주소에 "${regionName}"이 없는 장소: ${addressMismatch.length}건`);
  for (const p of addressMismatch.slice(0, 10)) {
    console.log(`  ⚠️ ${p.title} — ${p.addr1 ?? p.jibunAddr ?? '(주소 없음)'}`);
  }
  if (addressMismatch.length > 10) {
    console.log(`  ... 외 ${addressMismatch.length - 10}건`);
  }
  console.log('  ※ 이 항목은 주소 표기 차이가 있을 수 있어 경고만 하고 자동 FAIL 처리하지 않음.');

  console.log(`\n${passed}/${total} 통과`);

  if (passed !== total) {
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());