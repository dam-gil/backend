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

// 축제 동기화는 운영에서도 정기적으로 돌아야 한다(cron) — 다만 가드를 걷어내지는 않고,
// `--force-production` 을 명시한 실행만 통과시킨다. 플래그 없이 운영에 대고 실행하면 기존과
// 똑같이 즉시 종료된다(실수로 운영 DB에 시드하는 사고 방지).
// argv 는 parseArgs() 보다 먼저 필요해서 여기서 직접 본다(가드가 DB 접근 전에 돌아야 하므로).
assertNotProduction('festival:preprocess', {
  allowProduction: process.argv.includes('--force-production'),
});

import { NestFactory } from '@nestjs/core';
import { RegionLevel, RegionSource } from '@prisma/client';

import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { TourApiService } from '../src/integrations/tour-api/tour-api.service';
import { AdministrativeRegionEnrichmentService } from '../src/modules/regions/administrative-region-enrichment.service';
import { evaluatePlaceCoordinate } from '../src/modules/places/place-coordinate-quality';

interface RegionTarget {
  regionId: string;
  regionName: string;
  areaCode: string;
  sigunguCode: string;
}

/**
 * 전국조회 모드(--nationwide)용 가상 target.
 *
 * 왜 필요한가: TourAPI 축제 데이터는 areacode/sigungucode 가 대부분 빈 값이라(2026-09-14 실측:
 * 샘플 100건 중 1건만 채워짐) 시군구별 조회(--all)로는 한 건도 안 잡힌다. 반면 지역 파라미터
 * 없이 부르면 전국 264건이 그대로 온다(/festivals 가 264건을 받는 원리와 동일).
 *
 * areaCode/sigunguCode 를 빈 문자열로 두면 TourApiService.callOnce() 가 빈 값 파라미터를
 * 쿼리에서 빼주므로(tour-api.service.ts), fetch/ingest 경로를 하나도 안 고치고 그대로 탄다.
 *
 * regionId 는 이제 **아무 데서도 안 쓴다**(빈 문자열인 채로 남는다). 예전엔 upsert 가
 * `target.regionId || null` 로 썼는데, 그게 매 sync 마다 backfill 이 채운 canonical regionId 를
 * NULL 로 지우는 버그였다(ingestFestival 의 update 블록 주석 참고).
 */
const NATIONWIDE_TARGET: RegionTarget = {
  regionId: '',
  regionName: '전국',
  areaCode: '',
  sigunguCode: '',
};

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

  firstimage?: string;
  firstimage2?: string;

  areacode?: string;
  sigungucode?: string;

  modifiedtime?: string;

  [key: string]: any;
}

let prisma: PrismaService;
let tour: TourApiService;
let administrativeRegionEnrichment: AdministrativeRegionEnrichmentService;

const REQUEST_DELAY_MS = 150;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 대표 이미지 URL 정규화.
 *
 * ① firstimage 가 비고 firstimage2(썸네일)만 오는 편차가 있어 둘 중 있는 쪽을 쓴다
 *    (place-cache.service 와 같은 규칙). 둘 다 없으면 null.
 * ② http 로 오는 게 섞여 있어(2026-09-20 운영 실측: 273건 중 1건 — 사천에어쇼) https 로 올린다.
 *    앱이 https 면 http 이미지는 mixed content 로 차단될 수 있다. tong.visitkorea.or.kr 은 같은
 *    경로가 https 로도 200 을 주는 걸 확인하고 치환한다 — https 를 안 받는 호스트까지 깨뜨리지
 *    않으려고 TourAPI 이미지 호스트에만 적용한다.
 */
function normalizeFestivalImage(item: TourFestivalItem): string | null {
  const raw = String(item.firstimage || item.firstimage2 || '').trim();
  if (!raw) return null;
  return raw.replace(/^http:\/\/(tong\.visitkorea\.or\.kr)/i, 'https://$1');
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

async function resolveAllTargets(): Promise<RegionTarget[]> {
  const mappings =
    await prisma.regionExternalMapping.findMany({
      where: {
        source: RegionSource.tour,
        region: {
          is: {
            level: RegionLevel.sgg,
          },
        },
      },
      select: {
        regionId: true,
        externalCode: true,
        region: {
          select: {
            name: true,
          },
        },
      },
    });

  const targets: RegionTarget[] = [];

  for (const mapping of mappings) {
    const matched = mapping.externalCode.match(
      /^(\d+)_(\d+)$/,
    );

    if (!matched) {
      continue;
    }

    targets.push({
      regionId: mapping.regionId,
      regionName: mapping.region.name,
      areaCode: matched[1],
      sigunguCode: matched[2],
    });
  }

  targets.sort(
    (left, right) =>
      Number(left.areaCode) - Number(right.areaCode) ||
      Number(left.sigunguCode) -
        Number(right.sigunguCode),
  );

  const seenRegionIds = new Set<string>();

  return targets.filter((target) => {
    if (seenRegionIds.has(target.regionId)) {
      return false;
    }

    seenRegionIds.add(target.regionId);
    return true;
  });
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
  let regionEnriched = 0;
  let regionReused = 0;
  let regionEnrichmentFailed = 0;
  let regionEnrichmentSkipped = 0;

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
          lat: true,
          lng: true,
          emdName: true,
          riName: true,
          legalRegionCode: true,
          regionEnrichedAt: true,
        },
      });

    let emdName: string | null = null;
    let riName: string | null = null;
    let legalRegionCode: string | null = null;
    let regionEnrichedAt: Date | null = null;

    if (
      coordinateQuality.isSearchable === false ||
      lat === null ||
      lng === null
    ) {
      regionEnrichmentSkipped += 1;
    } else if (
      existing &&
      existing.lat === lat &&
      existing.lng === lng &&
      existing.legalRegionCode?.trim()
    ) {
      emdName = existing.emdName;
      riName = existing.riName;
      legalRegionCode = existing.legalRegionCode;
      regionEnrichedAt = existing.regionEnrichedAt;
      regionReused += 1;
    } else {
      try {
        const enrichment =
          await administrativeRegionEnrichment.enrichByCoordinate(
            lat,
            lng,
          );

        if (enrichment) {
          emdName = enrichment.emdName;
          riName = enrichment.riName;
          legalRegionCode = enrichment.legalRegionCode;
          regionEnrichedAt = enrichment.regionEnrichedAt;
          regionEnriched += 1;
        } else {
          regionEnrichmentFailed += 1;
        }
      } catch (error) {
        emdName = null;
        riName = null;
        legalRegionCode = null;
        regionEnrichedAt = null;
        regionEnrichmentFailed += 1;

        const message =
          error instanceof Error
            ? error.message
            : String(error);

        console.warn(
          `[행정구역 보강 실패] externalId=${externalId} ` +
            `name=${name} error=${message}`,
        );
      } finally {
        await sleep(REQUEST_DELAY_MS);
      }
    }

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

        // regionId 는 일부러 안 넘긴다 — 아래 update 의 주석 참고.
        // (안 넘기면 Prisma 가 NULL 로 두고, backfill-festival-region 이 주소에서 채운다.)

        lat,
        lng,
        emdName,
        riName,
        legalRegionCode,
        regionEnrichedAt,

        eventStartDate,
        eventEndDate,

        cat1:
          String(item.cat1 ?? '').trim() || null,

        cat2:
          String(item.cat2 ?? '').trim() || null,

        cat3:
          String(item.cat3 ?? '').trim() || null,

        // 대표 이미지 — 정규화 규칙은 normalizeFestivalImage 참고(firstimage2 폴백 + https 승격)
        firstImage: normalizeFestivalImage(item),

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

        // ⚠️ regionId 를 여기서 절대 쓰지 않는다(필드 자체를 빼서 기존 값을 보존한다).
        //
        // 왜: 이 스크립트의 주 사용처인 --nationwide 는 target.regionId 가 빈 문자열이라
        // `target.regionId || null` 이 **매번 NULL 로 덮어썼다**. 주간 cron 이 매주 토요일
        // 돌면서 backfill-festival-region 이 채워둔 canonical regionId 를 지워온 것이다.
        // 2026-09-20 운영 실측: festivals 321건 중 regionId 가 남은 건 26건뿐이었고, 그 26건은
        // 전부 "TourAPI 응답에 안 잡혀 sync 가 손대지 못한" 행이었다 — 그래서 regionId 와
        // firstImage 의 교집합이 0건이 되고, 지역 필터 검색은 늘 이미지 없는 결과만 돌려줬다.
        //
        // 근본적으로 sync 는 TourAPI areaCode 기반이라 canonical Region 을 만들 수 없다.
        // regionId 의 소유권은 backfill-festival-region(주소 토큰 매칭) 한 곳에만 둔다.

        lat,
        lng,
        emdName,
        riName,
        legalRegionCode,
        regionEnrichedAt,

        eventStartDate,
        eventEndDate,

        cat1:
          String(item.cat1 ?? '').trim() || null,

        cat2:
          String(item.cat2 ?? '').trim() || null,

        cat3:
          String(item.cat3 ?? '').trim() || null,

        // 대표 이미지 — 정규화 규칙은 normalizeFestivalImage 참고(firstimage2 폴백 + https 승격)
        firstImage: normalizeFestivalImage(item),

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
    regionEnriched,
    regionReused,
    regionEnrichmentFailed,
    regionEnrichmentSkipped,
    statusCount,
  };
}

/**
 * 적재 후 DB 상태 요약.
 *
 * ⚠️ regionId 로 좁히지 않는다. 전국 모드(--nationwide)는 target.regionId 가 빈 문자열이라
 * 예전엔 `regionId: null` 로 집계했는데, sync 가 regionId 를 NULL 로 덮어쓰던 시절엔 그게
 * 우연히 "방금 적재한 행"과 겹쳐 맞는 것처럼 보였다. 이제 sync 가 regionId 를 안 건드리므로
 * 그 필터는 "backfill 이 아직 못 채운 행"을 세는 꼴이 돼 숫자가 거짓말이 된다
 * (2026-09-20 실측 기준 321건이 26건으로 보였을 것).
 * 지역별 내역이 필요하면 festival-region:verify 를 쓴다.
 */
async function printRegionSummary(
  _target: RegionTarget,
) {
  const [
    total,
    searchable,
    excluded,
    noStartDate,
    noEndDate,
  ] = await Promise.all([
    prisma.festival.count(),

    prisma.festival.count({
      where: {
        isSearchable: true,
      },
    }),

    prisma.festival.count({
      where: {
        isSearchable: false,
      },
    }),

    prisma.festival.count({
      where: {
        eventStartDate: null,
      },
    }),

    prisma.festival.count({
      where: {
        eventEndDate: null,
      },
    }),
  ]);

  console.log('\n[DB 요약 — 전체 기준]');
  console.log(`전체 Festival: ${total}건`);
  console.log(`검색 가능: ${searchable}건`);
  console.log(`검색 제외: ${excluded}건`);
  console.log(`시작일 없음: ${noStartDate}건`);
  console.log(`종료일 없음: ${noEndDate}건`);
}

async function processAllTargets(
  args: Record<string, string>,
  from: string,
  rows: number,
) {
  if (args.region !== undefined) {
    throw new Error(
      '--all과 --region은 함께 사용할 수 없습니다.',
    );
  }

  if (args.sigungu !== undefined) {
    throw new Error(
      '--all과 --sigungu는 함께 사용할 수 없습니다.',
    );
  }

  let limit: number | undefined;

  if (args.limit !== undefined) {
    limit = Number(args.limit);

    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error(
        `--limit은 1 이상의 정수여야 합니다. 현재 값=${args.limit}`,
      );
    }
  }

  let targets = await resolveAllTargets();

  if (args.area) {
    targets = targets.filter(
      (target) => target.areaCode === args.area,
    );
  }

  if (limit !== undefined) {
    targets = targets.slice(0, limit);
  }

  if (targets.length === 0) {
    throw new Error(
      '처리할 Festival 대상 지역이 없습니다. ' +
        '--area 값과 RegionExternalMapping을 확인하세요.',
    );
  }

  let successCount = 0;
  const tourFestivalIds = new Set<string>();
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let excluded = 0;
  let regionEnriched = 0;
  let regionReused = 0;
  let regionEnrichmentFailed = 0;
  let regionEnrichmentSkipped = 0;

  const failures: Array<{
    target: RegionTarget;
    message: string;
  }> = [];

  console.log(
    '=== Damgil Festival preprocessing (all) ===',
  );
  console.log(
    `eventStartDate=${from} / rows=${rows}`,
  );

  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index];

    console.log(
      `\n[${index + 1}/${targets.length}] ` +
        `${target.regionName} ` +
        `(${target.areaCode}_${target.sigunguCode})`,
    );

    try {
      const items = await fetchAllFestivals(
        target,
        from,
        rows,
      );

      for (const item of items) {
        const externalId = String(
          item.contentid ?? '',
        ).trim();

        if (externalId) {
          tourFestivalIds.add(externalId);
        }
      }

      console.log(`TourAPI Festival: ${items.length}`);

      const result = await ingestFestival(
        target,
        items,
      );

      successCount += 1;
      created += result.created;
      updated += result.updated;
      skipped += result.skipped;
      excluded += result.excluded;
      regionEnriched += result.regionEnriched;
      regionReused += result.regionReused;
      regionEnrichmentFailed +=
        result.regionEnrichmentFailed;
      regionEnrichmentSkipped +=
        result.regionEnrichmentSkipped;

      console.log(
        `created=${result.created} ` +
          `updated=${result.updated} ` +
          `skipped=${result.skipped} ` +
          `excluded=${result.excluded}`,
      );
      console.log(
        `regionEnriched=${result.regionEnriched} ` +
          `regionReused=${result.regionReused} ` +
          `regionEnrichmentFailed=${result.regionEnrichmentFailed} ` +
          `regionEnrichmentSkipped=${result.regionEnrichmentSkipped}`,
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : String(error);

      failures.push({ target, message });

      console.error(
        `[FAILED] ${target.regionName} ` +
          `(${target.areaCode}_${target.sigunguCode}): ` +
          message,
      );
    }

    if (index < targets.length - 1) {
      await sleep(REQUEST_DELAY_MS);
    }
  }

  // 무인 크론 로그(/var/log/triplog-festival-sync.log)에서 한 줄 grep 으로 결과를 보기 위한 요약.
  // 아래 사람이 읽는 블록은 그대로 두고, 기계가 집는 줄을 하나 더 둔다 —
  // `grep '\[festival:sync\]' ...` 로 회차별 성패를 바로 확인할 수 있다.
  console.log(
    `[festival:sync] regions=${targets.length} ok=${successCount} failed=${failures.length} ` +
      `festivals=${tourFestivalIds.size} created=${created} updated=${updated} ` +
      `excluded=${excluded} enrichFailed=${regionEnrichmentFailed}`,
  );

  console.log('\n[전국 처리 요약]');
  console.log(`대상 지역 수: ${targets.length}`);
  console.log(`성공 지역 수: ${successCount}`);
  console.log(`실패 지역 수: ${failures.length}`);
  console.log(
    `TourAPI 고유 Festival 총 건수: ${tourFestivalIds.size}`,
  );
  console.log(`created 총합: ${created}`);
  console.log(`updated 총합: ${updated}`);
  console.log(`skipped 총합: ${skipped}`);
  console.log(`excluded 총합: ${excluded}`);
  console.log(`regionEnriched 총합: ${regionEnriched}`);
  console.log(`regionReused 총합: ${regionReused}`);
  console.log(
    `regionEnrichmentFailed 총합: ${regionEnrichmentFailed}`,
  );
  console.log(
    `regionEnrichmentSkipped 총합: ${regionEnrichmentSkipped}`,
  );

  if (failures.length > 0) {
    console.log('\n[실패 지역]');

    for (const failure of failures) {
      console.log(`지역명: ${failure.target.regionName}`);
      console.log(
        `지역 코드: ${failure.target.areaCode}_` +
          failure.target.sigunguCode,
      );
      console.log(`오류 메시지: ${failure.message}`);
    }

    process.exitCode = 1;
  }
}

async function main() {
  const args = parseArgs();

  if (
    args.all !== undefined &&
    args.all !== 'true'
  ) {
    throw new Error(
      '--all은 값 없이 사용하거나 --all=true로 지정하세요.',
    );
  }

  if (
    args.all !== 'true' &&
    args.limit !== undefined
  ) {
    throw new Error(
      '--limit은 --all 모드에서만 사용할 수 있습니다.',
    );
  }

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

  if (args.all === 'true') {
    await processAllTargets(args, from, rows);
    return;
  }

  // --nationwide: 지역 파라미터 없이 전국 조회(TourAPI 축제는 지역코드가 비어 있어 시군구 순회로는
  // 0건이다). 나머지 fetch/ingest/요약 경로는 단일 지역 모드와 완전히 동일하게 재사용한다.
  const target =
    args.nationwide === 'true'
      ? NATIONWIDE_TARGET
      : await resolveTarget(args);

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
  console.log(`regionEnriched=${result.regionEnriched}`);
  console.log(`regionReused=${result.regionReused}`);
  console.log(
    `regionEnrichmentFailed=${result.regionEnrichmentFailed}`,
  );
  console.log(
    `regionEnrichmentSkipped=${result.regionEnrichmentSkipped}`,
  );

  console.log('\n[좌표 품질]');

  for (const [status, count] of result.statusCount) {
    console.log(`${status}: ${count}건`);
  }

  await printRegionSummary(target);

  // 크론 로그 grep 용 한 줄 — processAllTargets(--all) 와 같은 형식으로 맞춘다.
  console.log(
    `[festival:sync] regions=1 ok=1 failed=0 ` +
      `festivals=${items.length} created=${result.created} updated=${result.updated} ` +
      `excluded=${result.excluded} enrichFailed=${result.regionEnrichmentFailed}`,
  );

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
  administrativeRegionEnrichment = app.get(
    AdministrativeRegionEnrichmentService,
  );

  try {
    await main();
  } finally {
    await app.close();
  }
}

// ⚠️ 직접 실행일 때만 돈다. verify 스크립트가 ingestFestival 을 import 해서 같은 코드 경로를
// 테스트하는데, 가드가 없으면 import 만으로 전국 sync 가 통째로 실행된다.
if (require.main === module) {
  bootstrap().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

/**
 * verify 전용 의존성 주입 — 운영 경로(bootstrap)는 그대로 두고, 테스트가 같은 모듈 스코프
 * 변수를 채워서 ingestFestival 을 실제 코드 그대로 호출할 수 있게 한다.
 */
export function __setFestivalSyncDepsForVerify(deps: {
  prisma: PrismaService;
  tour: TourApiService;
  administrativeRegionEnrichment: AdministrativeRegionEnrichmentService;
}) {
  prisma = deps.prisma;
  tour = deps.tour;
  administrativeRegionEnrichment = deps.administrativeRegionEnrichment;
}

export { ingestFestival, normalizeFestivalImage, NATIONWIDE_TARGET };
export type { TourFestivalItem, RegionTarget };
