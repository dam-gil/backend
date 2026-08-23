/**
 * Damgil Place preprocessing / DB ingest
 *
 * Goals
 * - Select a sigungu dynamically (--region=강릉시 or --area=32 --sigungu=1)
 * - TourAPI: attraction/culture/activity/lodging/shopping, full pagination
 * - Kakao: food/cafe, keyword search (max ~45 docs per lane per query)
 * - Reuse the backend's common normalizers
 * - Save through PlaceMasterService.ensurePlace()
 * - Same-source external ID refresh, cross-source dedup, AUTO_MATCHED/NEEDS_REVIEW/new Place
 *
 * Examples
 *   npx ts-node --transpile-only scripts/preprocess-places.ts --region=강릉시
 *   npx ts-node --transpile-only scripts/preprocess-places.ts --region=강릉시 --source=tour
 *   npx ts-node --transpile-only scripts/preprocess-places.ts --region=강릉시 --source=kakao
 *   npx ts-node --transpile-only scripts/preprocess-places.ts --area=32 --sigungu=1
 */

import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('place:preprocess');

import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PlaceMasterService } from '../src/modules/places/place-master.service';
import { AdministrativeRegionEnrichmentService } from '../src/modules/regions/administrative-region-enrichment.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  PlaceCategoryCode,
  PlaceMatchType,
  PlaceOptimizationRole,
  PlaceSource,
  PlaceStatus,
  RegionLevel,
  RegionSource,
} from '@prisma/client';
import {
  KakaoNormalizeOptions,
  NormalizedPlace,
  normalizeKakaoPlace,
  normalizeTourPlace,
} from '../src/modules/places/place-normalizer';
import { computeContentHash } from '../src/modules/places/place-dedup';

const TOUR_KEY = process.env.TOUR_API_KEY ?? '';
const KAKAO_KEY = process.env.KAKAO_REST_KEY ?? '';

const TOUR_BASE = 'https://apis.data.go.kr/B551011/KorService2';
const KAKAO_KEYWORD_URL = 'https://dapi.kakao.com/v2/local/search/keyword.json';

const REQUEST_DELAY_MS = 120;
const DEFAULT_TOUR_ROWS = 100;

let prisma: PrismaService;
let placeMaster: PlaceMasterService;
let administrativeRegionEnrichment: AdministrativeRegionEnrichmentService;

const TOUR_BATCH_TYPES = ['12', '14', '28', '32', '38'] as const;
const KAKAO_LANES = [
  { lane: 'food' as const, categoryGroupCode: 'FD6' },
  { lane: 'cafe' as const, categoryGroupCode: 'CE7' },
];

type RequestedSource = 'all' | 'tour' | 'kakao';

type RegionEnrichmentResult =
  | 'enriched'
  | 'reused'
  | 'failed'
  | 'skipped';

interface RegionTarget {
  regionId: string;
  regionName: string;
  areaCode: string;
  sigunguCode: string;
}

interface TourPlaceItem {
  contentid: string;
  contenttypeid: string;
  title: string;
  addr1?: string;
  tel?: string;
  mapx?: string;
  mapy?: string;
  cat1?: string;
  cat2?: string;
  cat3?: string;
  firstimage?: string;
  firstimage2?: string;
  sigungucode?: string;
  modifiedtime?: string;
  [key: string]: any;
}

interface KakaoPlaceItem {
  id: string;
  place_name: string;
  category_group_code?: string;
  category_group_name?: string;
  category_name?: string;
  phone?: string;
  address_name?: string;
  road_address_name?: string;
  x?: string;
  y?: string;
  [key: string]: any;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(): Record<string, string> {
  const out: Record<string, string> = {};

  for (const arg of process.argv.slice(2)) {
    const matched = arg.match(/^--([^=]+)(?:=(.*))?$/);
    if (matched) out[matched[1]] = matched[2] ?? 'true';
  }

  return out;
}

function parseRequestedSource(raw?: string): RequestedSource {
  const source = (raw ?? 'all').toLowerCase();
  if (source === 'all' || source === 'tour' || source === 'kakao') return source;
  throw new Error(`--source는 all|tour|kakao 중 하나여야 합니다. 현재 값=${raw}`);
}

function parseTourDate(raw?: string): Date | undefined {
  if (!raw || raw.length < 14) return undefined;

  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(4, 6));
  const day = Number(raw.slice(6, 8));
  const hour = Number(raw.slice(8, 10));
  const minute = Number(raw.slice(10, 12));
  const second = Number(raw.slice(12, 14));

  const date = new Date(year, month - 1, day, hour, minute, second);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

async function callTour(
  op: string,
  params: Record<string, string | number | undefined>,
): Promise<{ totalCount: number; items: TourPlaceItem[] }> {
  if (!TOUR_KEY) throw new Error('.env에 TOUR_API_KEY가 없습니다.');

  const query = new URLSearchParams({
    serviceKey: TOUR_KEY,
    MobileOS: 'ETC',
    MobileApp: 'Damgil',
    _type: 'json',
  });

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }

  const response = await fetch(`${TOUR_BASE}/${op}?${query.toString()}`, {
    signal: AbortSignal.timeout(20_000),
  });

  const text = await response.text();
  const json = JSON.parse(text);
  const header = json?.response?.header;

  if (!response.ok || !header || header.resultCode !== '0000') {
    throw new Error(
      `TourAPI ${op} 실패: HTTP=${response.status} / ${header?.resultMsg ?? '응답 이상'}`,
    );
  }

  const body = json.response.body;
  const rawItem = body?.items?.item;
  const items = !rawItem ? [] : Array.isArray(rawItem) ? rawItem : [rawItem];

  return {
    totalCount: Number(body?.totalCount ?? 0),
    items,
  };
}

async function fetchAllTourPlaces(
  target: RegionTarget,
  contentTypeId: string,
  rows: number,
): Promise<TourPlaceItem[]> {
  const all: TourPlaceItem[] = [];
  let pageNo = 1;

  while (true) {
    const { totalCount, items } = await callTour('areaBasedList2', {
      numOfRows: rows,
      pageNo,
      arrange: 'A',
      areaCode: target.areaCode,
      sigunguCode: target.sigunguCode,
      contentTypeId,
    });

    all.push(...items);

    if (items.length === 0 || pageNo * rows >= totalCount) break;

    pageNo += 1;
    await sleep(REQUEST_DELAY_MS);
  }

  return all;
}

async function fetchKakaoPlaces(
  target: RegionTarget,
  lane: KakaoNormalizeOptions['lane'],
  categoryGroupCode: string,
): Promise<KakaoPlaceItem[]> {
  if (!KAKAO_KEY) throw new Error('.env에 KAKAO_REST_KEY가 없습니다.');

  const merged: KakaoPlaceItem[] = [];
  const seenIds = new Set<string>();

  // Kakao keyword search has a practical pageable ceiling.
  // This is a preload/QA path; runtime search will still query Kakao directly later.
  const maxPages = 3;

  for (let page = 1; page <= maxPages; page += 1) {
    const query = new URLSearchParams({
      query: target.regionName,
      category_group_code: categoryGroupCode,
      page: String(page),
      size: '15',
    });

    const response = await fetch(`${KAKAO_KEYWORD_URL}?${query.toString()}`, {
      headers: {
        Authorization: `KakaoAK ${KAKAO_KEY}`,
      },
      signal: AbortSignal.timeout(10_000),
    });

    const json = (await response.json()) as any;

    if (!response.ok) {
      throw new Error(
        `Kakao 검색 실패: HTTP=${response.status} / ${json?.message ?? '응답 이상'}`,
      );
    }

    const documents = (json?.documents ?? []) as KakaoPlaceItem[];

    for (const item of documents) {
      if (!item.id || seenIds.has(String(item.id))) continue;

      // Region-wide keyword search can leak nearby places.
      // Keep only documents whose road/jibun address contains the selected sigungu name.
      const address = `${item.road_address_name ?? ''} ${item.address_name ?? ''}`;
      if (!address.includes(target.regionName)) continue;

      seenIds.add(String(item.id));
      merged.push(item);
    }

    if (json?.meta?.is_end || documents.length === 0) break;

    await sleep(REQUEST_DELAY_MS);
  }

  console.log(
    `  [kakao/${lane}] ${merged.length}건 수집 (region-wide keyword preload; 최대 약 45건 범위)`,
  );

  return merged;
}

const categoryCache = new Map<string, TourPlaceItem[]>();

async function categoryChildren(cat1?: string, cat2?: string): Promise<TourPlaceItem[]> {
  const key = `${cat1 ?? ''}:${cat2 ?? ''}`;
  const cached = categoryCache.get(key);
  if (cached) return cached;

  const { items } = await callTour('categoryCode2', {
    numOfRows: 100,
    pageNo: 1,
    cat1,
    cat2,
  }).catch(() => ({
    totalCount: 0,
    items: [] as TourPlaceItem[],
  }));

  categoryCache.set(key, items);
  return items;
}

async function resolveCategoryPath(
  cat1?: string,
  cat2?: string,
  cat3?: string,
): Promise<{ name: string | null; path: string | null }> {
  if (!cat1) return { name: null, path: null };

  const [cat1List, cat2List, cat3List] = await Promise.all([
    categoryChildren(),
    cat2 ? categoryChildren(cat1) : Promise.resolve([]),
    cat2 && cat3 ? categoryChildren(cat1, cat2) : Promise.resolve([]),
  ]);

  const findName = (list: TourPlaceItem[], code?: string) =>
    list.find((item) => String(item.code) === code)?.name as string | undefined;

  const cat1Name = findName(cat1List, cat1);
  const cat2Name = cat2 ? findName(cat2List, cat2) : undefined;
  const cat3Name = cat3 ? findName(cat3List, cat3) : undefined;

  return {
    name: cat1Name ?? null,
    path: [cat1Name, cat2Name, cat3Name].filter(Boolean).join(' > ') || null,
  };
}

async function resolveTarget(args: Record<string, string>): Promise<RegionTarget> {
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
        `지역 "${args.region}"을 Region 테이블에서 찾지 못했습니다. 먼저 region 전처리를 실행하세요.`,
      );
    }

    if (matches.length > 1) {
      throw new Error(
        `지역명 "${args.region}"이 ${matches.length}개로 중복됩니다. --area=... --sigungu=... 로 지정하세요.`,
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

    const tourMapping = mappings.find((row) => row.externalCode.includes('_'));
    if (!tourMapping) {
      throw new Error(
        `"${args.region}"의 TourAPI 시군구 매핑을 찾지 못했습니다. region 전처리를 다시 확인하세요.`,
      );
    }

    const [areaCode, sigunguCode] = tourMapping.externalCode.split('_');

    return {
      regionId: region.id,
      regionName: region.name,
      areaCode,
      sigunguCode,
    };
  }

  if (args.area && args.sigungu) {
    const externalCode = `${args.area}_${args.sigungu}`;

    const mapping = await prisma.regionExternalMapping.findUnique({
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
        `TourAPI 지역 매핑 ${externalCode}를 찾지 못했습니다. 먼저 region 전처리를 실행하세요.`,
      );
    }

    const region = await prisma.region.findUnique({
      where: { id: mapping.regionId },
      select: { name: true },
    });

    if (!region) {
      throw new Error(`regionId=${mapping.regionId}가 Region 테이블에 없습니다.`);
    }

    return {
      regionId: mapping.regionId,
      regionName: region.name,
      areaCode: args.area,
      sigunguCode: args.sigungu,
    };
  }

  throw new Error(
    '대상 지역을 지정해야 합니다. 예: --region=강릉시 또는 --area=32 --sigungu=1',
  );
}

async function enrichPlaceRegion(
  placeId: string,
): Promise<RegionEnrichmentResult> {
  const place = await prisma.place.findUnique({
    where: { id: placeId },
    select: {
      id: true,
      title: true,
      lat: true,
      lng: true,
      isSearchable: true,
      emdName: true,
      riName: true,
      legalRegionCode: true,
      regionEnrichedAt: true,
    },
  });

  if (
    !place ||
    place.lat === null ||
    place.lng === null ||
    place.isSearchable === false
  ) {
    return 'skipped';
  }

  if (place.legalRegionCode?.trim()) {
    return 'reused';
  }

  try {
    const enrichment =
      await administrativeRegionEnrichment.enrichByCoordinate(
        place.lat,
        place.lng,
      );

    if (!enrichment) {
      throw new Error('Kakao B(법정구역) 문서 또는 code 없음');
    }

    await prisma.place.update({
      where: { id: place.id },
      data: {
        emdName: enrichment.emdName,
        riName: enrichment.riName,
        legalRegionCode: enrichment.legalRegionCode,
        regionEnrichedAt: enrichment.regionEnrichedAt,
      },
    });

    return 'enriched';
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : String(error);

    console.warn(
      `[행정구역 보강 실패] placeId=${place.id} ` +
        `title=${place.title} error=${message}`,
    );
    return 'failed';
  } finally {
    await sleep(REQUEST_DELAY_MS);
  }
}

async function saveThroughPlaceMaster(
  normalized: NormalizedPlace,
): Promise<{
  placeResult: 'created' | 'reused';
  regionResult: RegionEnrichmentResult;
}> {
  const result = await placeMaster.ensurePlace(normalized);
  const regionResult = await enrichPlaceRegion(result.id);
  return {
    placeResult: result.created ? 'created' : 'reused',
    regionResult,
  };
}

async function ingestTour(target: RegionTarget, rows: number) {
  let created = 0;
  let reused = 0;
  let regionEnriched = 0;
  let regionReused = 0;
  let regionEnrichmentFailed = 0;
  let regionEnrichmentSkipped = 0;

  console.log('\n=== TourAPI 장소 적재 ===');

  for (const contentTypeId of TOUR_BATCH_TYPES) {
    const items = await fetchAllTourPlaces(target, contentTypeId, rows);

    for (const item of items) {
      if (!item.contentid || !item.title) continue;

      const categoryPath = await resolveCategoryPath(item.cat1, item.cat2, item.cat3);

      const normalized = normalizeTourPlace(item, {
        regionId: target.regionId,
        categoryPath,
        sourceUpdatedAt: parseTourDate(item.modifiedtime),
      });

      const result = await saveThroughPlaceMaster(normalized);
      if (result.placeResult === 'created') created += 1;
      else reused += 1;

      if (result.regionResult === 'enriched') regionEnriched += 1;
      else if (result.regionResult === 'reused') regionReused += 1;
      else if (result.regionResult === 'failed') regionEnrichmentFailed += 1;
      else regionEnrichmentSkipped += 1;
    }

    console.log(`  [tour/type=${contentTypeId}] ${items.length}건 처리`);
  }

  return {
    created,
    reused,
    regionEnriched,
    regionReused,
    regionEnrichmentFailed,
    regionEnrichmentSkipped,
  };
}

async function ingestKakao(target: RegionTarget) {
  let created = 0;
  let reused = 0;
  let regionEnriched = 0;
  let regionReused = 0;
  let regionEnrichmentFailed = 0;
  let regionEnrichmentSkipped = 0;

  console.log('\n=== Kakao 음식점/카페 적재 ===');

  for (const { lane, categoryGroupCode } of KAKAO_LANES) {
    const items = await fetchKakaoPlaces(target, lane, categoryGroupCode);

    for (const item of items) {
      if (!item.id || !item.place_name) continue;

      const normalized = normalizeKakaoPlace(item, {
        regionId: target.regionId,
        lane,
      });

      const result = await saveThroughPlaceMaster(normalized);
      if (result.placeResult === 'created') created += 1;
      else reused += 1;

      if (result.regionResult === 'enriched') regionEnriched += 1;
      else if (result.regionResult === 'reused') regionReused += 1;
      else if (result.regionResult === 'failed') regionEnrichmentFailed += 1;
      else regionEnrichmentSkipped += 1;
    }
  }

  return {
    created,
    reused,
    regionEnriched,
    regionReused,
    regionEnrichmentFailed,
    regionEnrichmentSkipped,
  };
}

async function main() {
  const args = parseArgs();
  const source = parseRequestedSource(args.source);
  const rows = Number(args.rows ?? DEFAULT_TOUR_ROWS);

  if (!Number.isInteger(rows) || rows < 1 || rows > 1000) {
    throw new Error(`--rows는 1~1000 정수여야 합니다. 현재 값=${args.rows}`);
  }

  const target = await resolveTarget(args);

  console.log('=== Damgil Place preprocessing ===');
  console.log(
    `target=${target.regionName} / regionId=${target.regionId} / tour=${target.areaCode}_${target.sigunguCode} / source=${source}`,
  );

  let tourResult = {
    created: 0,
    reused: 0,
    regionEnriched: 0,
    regionReused: 0,
    regionEnrichmentFailed: 0,
    regionEnrichmentSkipped: 0,
  };
  let kakaoResult = {
    created: 0,
    reused: 0,
    regionEnriched: 0,
    regionReused: 0,
    regionEnrichmentFailed: 0,
    regionEnrichmentSkipped: 0,
  };

  if (source === 'all' || source === 'tour') {
    tourResult = await ingestTour(target, rows);
  }

  if (source === 'all' || source === 'kakao') {
    kakaoResult = await ingestKakao(target);
  }

  const byCategory = await prisma.place.groupBy({
    by: ['categoryCode'],
    where: {
      regionId: target.regionId,
      status: PlaceStatus.ACTIVE,
    },
    _count: { _all: true },
  });

  console.log('\n=== 완료 ===');
  console.log(
    `Tour created=${tourResult.created}, reused=${tourResult.reused} / Kakao created=${kakaoResult.created}, reused=${kakaoResult.reused}`,
  );
  console.log(
    `Tour region: enriched=${tourResult.regionEnriched}, reused=${tourResult.regionReused}, failed=${tourResult.regionEnrichmentFailed}, skipped=${tourResult.regionEnrichmentSkipped}`,
  );
  console.log(
    `Kakao region: enriched=${kakaoResult.regionEnriched}, reused=${kakaoResult.regionReused}, failed=${kakaoResult.regionEnrichmentFailed}, skipped=${kakaoResult.regionEnrichmentSkipped}`,
  );
  console.log(`\n${target.regionName} 카테고리별 ACTIVE Place`);
  for (const row of byCategory) {
    console.log(`  ${row.categoryCode}: ${row._count._all}건`);
  }

  console.log(
    '\n주의: Kakao region-wide keyword preload는 음식점/카페 전체 목록을 보장하지 않습니다. 실제 검색 API는 이후 Kakao 실시간 검색 fallback을 사용해야 합니다.',
  );
}

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  prisma = app.get(PrismaService);
  placeMaster = app.get(PlaceMasterService);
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
