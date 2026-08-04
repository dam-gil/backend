import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { TourRegion } from '@prisma/client';
import { haversineKm } from '../recommend/course-router';
import { SIDO_SEED, SIGUNGU_SEED_BY_AREA, TOURIST_ALIAS_SEED } from './region-seed-data';

export type RegionQuery = { type: 'tourapi'; areaCode: number; sigunguCode?: number } | { type: 'text'; value: string };

/**
 * COM-DATA-003 — 서로 다른 지역 표기(TourAPI 코드/행정 정식명/사용자 자유입력/관광 비행정 지명)를
 * 하나의 내부 지역 ID(TourRegion.id)로 연결. 기존 추천/코스/여행기록의 area 코드 사용은 이번에 안 건드림
 * (점진 이관 — 04_BACKEND_DESIGN 참고), 이 서비스는 새 조회 경로만 제공.
 */
@Injectable()
export class RegionsService {
  private readonly logger = new Logger(RegionsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** canonical id = areaCode*100 + sigunguCode(시도 자체는 0) — sigunguCode 는 areaCode 안에서만 유일해서 합성. */
  static compositeId(areaCode: number, sigunguCode?: number | null): number {
    return areaCode * 100 + (sigunguCode ?? 0);
  }

  /** 공백 제거만 하는 규칙 기반 정규화 — 진짜 오타/유사 표기 매칭(fuzzy)은 범위 밖(00_STATUS 갭 참고). */
  static normalize(input: string): string {
    return input.trim().replace(/\s+/g, '');
  }

  /** TourAPI 코드 또는 자유 텍스트로 지역 조회. 못 찾으면 null(호출부가 에러코드로 변환). */
  async resolveRegion(query: RegionQuery): Promise<TourRegion | null> {
    if (query.type === 'tourapi') {
      const id = RegionsService.compositeId(query.areaCode, query.sigunguCode);
      return this.prisma.tourRegion.findUnique({ where: { id } });
    }
    const alias = RegionsService.normalize(query.value);
    if (!alias) return null;
    const row = await this.prisma.tourRegionAlias.findUnique({ where: { alias } });
    if (!row) return null;
    return this.prisma.tourRegion.findUnique({ where: { id: row.regionId } });
  }

  /** resolveRegion 의 명확한-미스 버전 — 못 찾으면 404 REGION_NOT_FOUND. */
  async resolveRegionOrThrow(query: RegionQuery): Promise<TourRegion> {
    const region = await this.resolveRegion(query);
    if (!region) {
      const desc = query.type === 'tourapi' ? `areaCode=${query.areaCode},sigunguCode=${query.sigunguCode}` : query.value;
      throw new NotFoundException({ code: 'REGION_NOT_FOUND', message: `지역을 찾을 수 없음: ${desc}` });
    }
    return region;
  }

  /** 시군구 → 소속 시도(광역) 조회. 시도 행에 그대로 호출하면 자기 자신 반환. */
  async getSido(regionId: number): Promise<TourRegion | null> {
    const region = await this.prisma.tourRegion.findUnique({ where: { id: regionId } });
    if (!region) return null;
    if (region.level === 'sido') return region;
    return this.prisma.tourRegion.findUnique({ where: { id: region.parentId! } });
  }

  /** 시도 → 소속 시군구 목록(광역 집계 반대 방향). */
  async listSigungu(sidoId: number): Promise<TourRegion[]> {
    return this.prisma.tourRegion.findMany({ where: { parentId: sidoId }, orderBy: { id: 'asc' } });
  }

  /**
   * 좌표로 가장 가까운 TourRegion 조회(중심좌표 기준 최근접, 정밀 GIS 아님) — COM-DATA-004 에서
   * TourAPI area/sigungu 코드가 비어있는 장소(예: 데이터 결손)의 폴백 경로로 사용.
   * 시드된 TourRegion 이 57개뿐이라 전수 스캔으로 충분(인덱스/PostGIS 불필요).
   */
  async resolveRegionByCoords(lat: number, lng: number): Promise<TourRegion | null> {
    const candidates = await this.prisma.tourRegion.findMany({ where: { lat: { not: null }, lng: { not: null } } });
    let best: TourRegion | null = null;
    let bestDist = Infinity;
    for (const r of candidates) {
      const d = haversineKm({ lat, lng }, { lat: r.lat!, lng: r.lng! });
      if (d < bestDist) {
        bestDist = d;
        best = r;
      }
    }
    return best;
  }

  /**
   * 시드 — 멱등(upsert). TourRegion: 시도 17개 + 강원/경북 시군구. TourRegionAlias: 정식명 자동 생성(admin) +
   * 관광 비행정 지명 수동 큐레이션(tourist). db push 직후 1회 실행 용도(scripts/seed-regions.ts).
   */
  async seed(): Promise<{ regions: number; aliases: number }> {
    let regionCount = 0;
    let aliasCount = 0;

    for (const sido of SIDO_SEED) {
      const id = RegionsService.compositeId(sido.areaCode);
      await this.prisma.tourRegion.upsert({
        where: { id },
        create: {
          id,
          level: 'sido',
          parentId: null,
          sidoName: sido.name,
          sigunguName: null,
          lat: sido.lat,
          lng: sido.lng,
          tourApiAreaCode: sido.areaCode,
          tourApiSigunguCode: null,
        },
        update: { sidoName: sido.name, lat: sido.lat, lng: sido.lng },
      });
      regionCount++;

      for (const rawAlias of [sido.name, ...sido.aliases]) {
        await this.upsertAlias(rawAlias, id, 'admin');
        aliasCount++;
      }

      const sigunguList = SIGUNGU_SEED_BY_AREA[sido.areaCode];
      if (!sigunguList) continue;
      for (const sg of sigunguList) {
        const sgId = RegionsService.compositeId(sido.areaCode, sg.sigunguCode);
        await this.prisma.tourRegion.upsert({
          where: { id: sgId },
          create: {
            id: sgId,
            level: 'sigungu',
            parentId: id,
            sidoName: sido.name,
            sigunguName: sg.name,
            lat: sg.lat,
            lng: sg.lng,
            tourApiAreaCode: sido.areaCode,
            tourApiSigunguCode: sg.sigunguCode,
          },
          update: { sigunguName: sg.name, lat: sg.lat, lng: sg.lng },
        });
        regionCount++;

        // 정식명 그대로 + 접미사(시/군/구) 뗀 축약형 — 시군구 이름은 전부 이 한 글자 접미사 규칙으로 커버됨.
        const short = sg.name.replace(/(시|군|구)$/, '');
        for (const rawAlias of [sg.name, short]) {
          await this.upsertAlias(rawAlias, sgId, 'admin');
          aliasCount++;
        }
      }
    }

    for (const t of TOURIST_ALIAS_SEED) {
      const regionId = RegionsService.compositeId(t.areaCode, t.sigunguCode);
      await this.upsertAlias(t.alias, regionId, 'tourist', t.note);
      aliasCount++;
    }

    this.logger.log(`지역 시드 완료: region=${regionCount}(upsert 호출 기준, 중복 upsert 포함) alias=${aliasCount}`);
    return { regions: regionCount, aliases: aliasCount };
  }

  private async upsertAlias(rawAlias: string, regionId: number, aliasType: 'admin' | 'tourist', note?: string): Promise<void> {
    const alias = RegionsService.normalize(rawAlias);
    if (!alias) return;
    await this.prisma.tourRegionAlias.upsert({
      where: { alias },
      create: { alias, regionId, aliasType, note },
      update: { regionId, aliasType, note },
    });
  }
}
