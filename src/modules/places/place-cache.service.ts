import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RegionsService } from '../regions/regions.service';
import { normalizeKakaoPlaceType, normalizeTourPlaceType } from './place-type.util';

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
