import { Injectable, Logger } from '@nestjs/common';
import { PlaceCache, Prisma } from '@prisma/client';
import { toHttpsTourImage } from '../../common/media/tour-image-url';
import { PrismaService } from '../../prisma/prisma.service';
import { RegionsService } from '../regions/regions.service';
import { haversineKm } from '../recommend/course-router';
import { normalizeKakaoPlaceType, normalizeTourPlaceType } from './place-type.util';
import { logStructured, maskSensitiveParams } from '../../common/logging/log-format';

/**
 * COM-DATA-004 — PlacesService 가 TourAPI/카카오에서 받은 원시 응답을 지나가는 김에 PlaceCache 에
 * write-through 하는 경량 레이어. 정기 대량 적재(전국 사전수집 배치)는 AI-SRV-008 몫이라 범위 밖 —
 * 이건 "요청이 지나갈 때마다 그 장소만 캐시에 남는다"는 lazy write 만 담당.
 *
 * place_id 포맷: TourAPI 는 원본 contentid 그대로(기존 TripItem.placeContentId/Course.items/
 * SavedPlace.contentId 에 이미 이 값이 저장돼 있어 재포맷 안 함), 카카오는 courses.service.ts 가
 * 이미 쓰던 `kakao_{id}` 접두를 그대로 표준(새 포맷 도입 아님) — 두 네임스페이스는 접두 유무로 겹치지 않음.
 */
@Injectable()
export class PlaceCacheService {
  private readonly logger = new Logger(PlaceCacheService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly regions: RegionsService,
  ) {}

  /** TourAPI 목록/상세 응답 아이템들을 캐시에 upsert. 실패는 삼킴(캐시는 부가기능, 본 응답을 막으면 안 됨). */
  async upsertTourItems(items: Record<string, any>[]): Promise<void> {
    for (const item of items) {
      try {
        await this.upsertOneTourItem(item);
      } catch (e) {
        this.logger.warn(`TourAPI 장소 캐시 upsert 실패(무시): contentid=${item?.contentid} ${(e as Error).message}`);
      }
    }
  }

  /** 카카오 카테고리 검색 응답 아이템들을 캐시에 upsert. */
  async upsertKakaoItems(items: Record<string, any>[], categoryGroupCode: string): Promise<void> {
    for (const item of items) {
      try {
        await this.upsertOneKakaoItem(item, categoryGroupCode);
      } catch (e) {
        this.logger.warn(`카카오 장소 캐시 upsert 실패(무시): id=${item?.id} ${(e as Error).message}`);
      }
    }
  }

  private async upsertOneTourItem(item: Record<string, any>): Promise<void> {
    const contentId = String(item.contentid ?? '');
    if (!contentId) return;

    const lat = item.mapy ? Number(item.mapy) : null;
    const lng = item.mapx ? Number(item.mapx) : null;
    const regionId = await this.resolveRegionIdForTourItem(item, lat, lng);

    await this.prisma.placeCache.upsert({
      where: { contentId },
      create: {
        contentId,
        source: 'tour',
        contentTypeId: item.contenttypeid ?? null,
        title: item.title ?? null,
        addr1: item.addr1 ?? null,
        lat,
        lng,
        cat1: item.cat1 || null,
        cat2: item.cat2 || null,
        cat3: item.cat3 || null,
        firstImage: item.firstimage || item.firstimage2 || null,
        overview: item.overview ?? null,
        regionId,
        placeType: normalizeTourPlaceType(item.contenttypeid),
      },
      update: {
        title: item.title ?? undefined,
        addr1: item.addr1 ?? undefined,
        lat: lat ?? undefined,
        lng: lng ?? undefined,
        regionId: regionId ?? undefined,
        placeType: normalizeTourPlaceType(item.contenttypeid),
        fetchedAt: new Date(),
      },
    });
  }

  private async upsertOneKakaoItem(item: Record<string, any>, categoryGroupCode: string): Promise<void> {
    const contentId = `kakao_${item.id}`;
    const lat = item.y ? Number(item.y) : null;
    const lng = item.x ? Number(item.x) : null;
    const address = item.road_address_name || item.address_name || '';
    const regionId = await this.resolveRegionIdForAddress(address, lat, lng);

    await this.prisma.placeCache.upsert({
      where: { contentId },
      create: {
        contentId,
        source: 'kakao',
        contentTypeId: null,
        title: item.place_name ?? null,
        addr1: address || null,
        lat,
        lng,
        regionId,
        placeType: normalizeKakaoPlaceType(categoryGroupCode),
      },
      update: {
        title: item.place_name ?? undefined,
        addr1: address || undefined,
        lat: lat ?? undefined,
        lng: lng ?? undefined,
        regionId: regionId ?? undefined,
        placeType: normalizeKakaoPlaceType(categoryGroupCode),
        fetchedAt: new Date(),
      },
    });
  }

  // ── AI-SRV-012 장애 시 폴백 읽기 경로 ──────────────────────────────
  // TourAPI/카카오가 재시도까지 실패했을 때 PlacesService 가 이 아래 메서드들로 place_cache 를
  // 대신 서빙한다. 카카오는 대상 아님(부분격리로 "카페 없이 완성"이 정책 — 캐시로 대체 서빙 안 함).

  /** 상세 폴백 — contentId 정확일치. */
  async findByContentId(contentId: string): Promise<PlaceCache | null> {
    return this.prisma.placeCache.findUnique({ where: { contentId } });
  }

  /** 검색 폴백 — 제목 부분일치(캐시 규모가 작아 LIKE 전수 스캔으로 충분, 대량 배치 전까지). */
  async searchByTitle(query: string, limit: number): Promise<PlaceCache[]> {
    if (!query) return [];
    return this.prisma.placeCache.findMany({ where: { source: 'tour', title: { contains: query } }, take: limit });
  }

  /** nearby() 폴백 — 좌표 반경 내(미터), 가까운 순. */
  async findNearby(lat: number, lng: number, radiusMeters: number, limit: number, contentTypeId?: string): Promise<PlaceCache[]> {
    const radiusKm = radiusMeters / 1000;
    const candidates = await this.prisma.placeCache.findMany({
      where: { source: 'tour', lat: { not: null }, lng: { not: null }, ...(contentTypeId ? { contentTypeId } : {}) },
    });
    return candidates
      .map((c) => ({ c, dist: haversineKm({ lat, lng }, { lat: c.lat!, lng: c.lng! }) }))
      .filter((x) => x.dist <= radiusKm)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, limit)
      .map((x) => x.c);
  }

  private postgisAvailable: boolean | null = null;

  /** 이 Postgres 연결에 PostGIS extension이 켜져 있는지(캐시됨) — PGlite/plain postgres는 항상 false. */
  async hasPostgis(): Promise<boolean> {
    if (this.postgisAvailable != null) return this.postgisAvailable;
    try {
      const rows = await this.prisma.$queryRaw<{ exists: boolean }[]>(
        Prisma.sql`SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname = 'postgis') AS "exists"`,
      );
      this.postgisAvailable = rows[0]?.exists === true;
    } catch (e) {
      this.logger.debug(`PostGIS 가용성 확인 실패(폴백 처리): ${(e as Error).message}`);
      this.postgisAvailable = false;
    }
    return this.postgisAvailable;
  }

  /**
   * TR-BE-005 흡수(P4) — 기록 위치 자동매핑용 좁은반경 탐색. 여행기록 담당의 로컬 places 스텁 대신 내
   * PlaceCache(COM-DATA-004 공용 참조)를 그대로 씀. PostGIS 있으면 ST_DWithin(인덱스 없이도
   * 정확도는 동일, 속도만 차이), 없으면 기존 findNearby()의 JS haversine 폴백을 그대로 재사용 —
   * capability 감지로 자동 분기라 PGlite 검증 환경은 항상 폴백 경로를 실제로 탄다.
   * ⚠️ nearby()/findNearby()의 기존 500m/3000m 호출부(코스·탐색용)는 이 메서드와 무관 — 무변경.
   */
  async findNearbyForRecordMatch(lat: number, lng: number, radiusMeters: number, limit: number): Promise<PlaceCache[]> {
    const usePostgis = await this.hasPostgis();
    // AI-SRV-014 — 좌표는 로그에 원본 정밀도로 남기지 않음(2자리 절삭), 갭#4 재발 방지
    logStructured(this.logger, 'debug', 'record_location_match', maskSensitiveParams({ lat, lng, radiusMeters, usePostgis }));

    if (usePostgis) {
      try {
        return await this.prisma.$queryRaw<PlaceCache[]>(Prisma.sql`
          SELECT *, ST_Distance(
            ST_SetSRID(ST_MakePoint("lng", "lat"), 4326)::geography,
            ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography
          ) AS dist
          FROM "place_cache"
          WHERE "source" = 'tour' AND "lat" IS NOT NULL AND "lng" IS NOT NULL
            AND ST_DWithin(
              ST_SetSRID(ST_MakePoint("lng", "lat"), 4326)::geography,
              ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography,
              ${radiusMeters}
            )
          ORDER BY dist ASC
          LIMIT ${limit}
        `);
      } catch (e) {
        this.logger.warn(`PostGIS 쿼리 실패 → JS haversine 폴백: ${(e as Error).message}`);
      }
    }
    return this.findNearby(lat, lng, radiusMeters, limit);
  }

  /** areaBased() 폴백 — regionId 로. 대상이 시도 행이면 소속 시군구 캐시도 같이 포함(코스생성 후보풀 커버리지). */
  async listByRegion(regionId: number, contentTypeId: string | undefined, limit: number): Promise<PlaceCache[]> {
    const region = await this.prisma.tourRegion.findUnique({ where: { id: regionId } });
    if (!region) return [];
    let regionIds = [regionId];
    if (region.level === 'sido') {
      const children = await this.prisma.tourRegion.findMany({ where: { parentId: regionId }, select: { id: true } });
      regionIds = regionIds.concat(children.map((c) => c.id));
    }
    return this.prisma.placeCache.findMany({
      where: { source: 'tour', regionId: { in: regionIds }, ...(contentTypeId ? { contentTypeId } : {}) },
      take: limit,
    });
  }

  /** PlaceCache row → TourAPI 원시 item 모양 복원(하위 호출부가 기대하는 필드명 그대로 — courses/recommend 무변경). */
  async toRawTourItem(cache: PlaceCache): Promise<Record<string, any>> {
    let areacode = '';
    let sigungucode = '';
    if (cache.regionId != null) {
      const region = await this.prisma.tourRegion.findUnique({ where: { id: cache.regionId } });
      if (region) {
        areacode = String(region.tourApiAreaCode);
        sigungucode = region.tourApiSigunguCode != null ? String(region.tourApiSigunguCode) : '';
      }
    }
    return {
      contentid: cache.contentId,
      contenttypeid: cache.contentTypeId ?? '',
      title: cache.title ?? '',
      addr1: cache.addr1 ?? '',
      mapx: cache.lng != null ? String(cache.lng) : '',
      mapy: cache.lat != null ? String(cache.lat) : '',
      cat1: cache.cat1 ?? '',
      cat2: cache.cat2 ?? '',
      cat3: cache.cat3 ?? '',
      // 캐시에 http 로 굳은 값이 있을 수 있다(적재 시점 규칙이 달랐던 과거 행) — 내보낼 때 승격.
      firstimage: toHttpsTourImage(cache.firstImage) ?? '',
      firstimage2: '',
      overview: cache.overview ?? '',
      areacode,
      sigungucode,
    };
  }

  /** area/sigungu 코드 우선, 비어있으면(TourAPI 데이터 결손) 좌표 최근접 폴백. */
  private async resolveRegionIdForTourItem(item: Record<string, any>, lat: number | null, lng: number | null): Promise<number | null> {
    const areaCode = Number(item.areacode);
    if (Number.isFinite(areaCode) && areaCode > 0) {
      const sigunguCode = Number(item.sigungucode);
      const region = await this.regions.resolveRegion({
        type: 'tourapi',
        areaCode,
        sigunguCode: Number.isFinite(sigunguCode) && sigunguCode > 0 ? sigunguCode : undefined,
      });
      if (region) return region.id;
    }
    if (lat != null && lng != null) {
      const region = await this.regions.resolveRegionByCoords(lat, lng);
      if (region) return region.id;
    }
    return null;
  }

  /** 카카오는 TourAPI 코드가 없어 주소 앞 토큰(시군구→시도 순)으로 먼저 시도, 안 되면 좌표 최근접. */
  private async resolveRegionIdForAddress(address: string, lat: number | null, lng: number | null): Promise<number | null> {
    const tokens = address.trim().split(/\s+/).filter(Boolean);
    // 카카오 주소는 "시도 시군구 ..." 순 — 시군구(더 구체적)부터, 안 되면 시도.
    for (const token of [tokens[1], tokens[0]]) {
      if (!token) continue;
      const region = await this.regions.resolveRegion({ type: 'text', value: token });
      if (region) return region.id;
    }
    if (lat != null && lng != null) {
      const region = await this.regions.resolveRegionByCoords(lat, lng);
      if (region) return region.id;
    }
    return null;
  }
}
