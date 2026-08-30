import { Injectable, Logger } from '@nestjs/common';
import { PlaceCache, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PlaceCacheService } from '../places/place-cache.service';

export interface BboxQuery {
  swLat: number;
  swLng: number;
  neLat: number;
  neLng: number;
  /** DB 에서 가져올 상한. 서비스가 limit+1 을 넣어 truncated 판정에 쓴다. */
  take: number;
}

/** 이 소스가 어디서 온 데이터이고 커버리지를 어떻게 봐야 하는지 — 응답에 그대로 실려 나간다. */
export interface BboxSourceMeta {
  source: 'place_cache' | 'place_master';
  /**
   * full  = 이 소스가 해당 영역을 사실상 전수 커버(마스터 데이터)
   * partial = "조회된 적 있는 장소"만 있는 캐시라 빈 영역이 있을 수 있음
   */
  coverage: 'full' | 'partial';
}

/**
 * MAP-BE-003 — bbox 장소 조회 소스 추상화.
 *
 * 지금 유일하게 "운영에 데이터가 있고 안정적인" 소스가 place_cache 라 그걸 쓰지만(2026-08-30 실측:
 * place_cache 442건 / canonical places 0건), canonical Place master 가 채워지면 이 인터페이스의
 * 구현체만 갈아끼워 전환할 수 있게 분리해 둔다 — 호출부(MapService)와 응답 계약은 그대로 둔 채.
 */
export interface MapBboxSource {
  readonly meta: BboxSourceMeta;
  findInBbox(q: BboxQuery): Promise<PlaceCache[]>;
}

@Injectable()
export class PlaceCacheBboxSource implements MapBboxSource {
  private readonly logger = new Logger(PlaceCacheBboxSource.name);

  readonly meta: BboxSourceMeta = {
    source: 'place_cache',
    // ⚠️ 정직하게 partial — place_cache 는 nearby/search/detail 조회를 한 번이라도 탄 장소만 쌓이는
    // 캐시라, 아무도 안 본 지역은 비어 있다(실측: 442건이 0.1도 셀 159개에 분산). 이 값은 응답에
    // 그대로 나가서 프론트가 "이 지역은 아직 데이터가 적어요"를 표시할 수 있게 한다 — 빈 배열만
    // 주면 사용자가 "지도가 고장났다"고 오해한다.
    coverage: 'partial',
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly placeCache: PlaceCacheService,
  ) {}

  /**
   * PostGIS 있으면 ST_MakeEnvelope 로 영역 질의(GIST 인덱스 사용), 없으면 순수 위/경도 범위 비교로
   * 폴백한다 — 기존 findNearbyForRecordMatch() 의 capability 감지 분기와 동일한 원칙이라
   * PostGIS 없는 환경(PGlite)도 결과 정확도는 같고 속도만 다르다.
   */
  async findInBbox(q: BboxQuery): Promise<PlaceCache[]> {
    if (await this.placeCache.hasPostgis()) {
      try {
        return await this.prisma.$queryRaw<PlaceCache[]>(Prisma.sql`
          SELECT * FROM "place_cache"
          WHERE "lat" IS NOT NULL AND "lng" IS NOT NULL
            AND ST_Intersects(
              ST_SetSRID(ST_MakePoint("lng", "lat"), 4326)::geography,
              ST_MakeEnvelope(${q.swLng}, ${q.swLat}, ${q.neLng}, ${q.neLat}, 4326)::geography
            )
          ORDER BY "contentId"
          LIMIT ${q.take}
        `);
      } catch (e) {
        this.logger.warn(`PostGIS bbox 질의 실패 → 범위비교 폴백: ${(e as Error).message}`);
      }
    }

    return this.prisma.placeCache.findMany({
      where: {
        lat: { gte: q.swLat, lte: q.neLat },
        lng: { gte: q.swLng, lte: q.neLng },
      },
      orderBy: { contentId: 'asc' }, // 페이지 간 안정 정렬 + dedup 이 예측 가능하게
      take: q.take,
    });
  }
}
