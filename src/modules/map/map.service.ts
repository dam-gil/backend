import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PlacesService } from '../places/places.service';
import { BehaviorLoggerService } from '../../common/behavior/behavior-logger.service';
import { haversineKm } from '../recommend/course-router';
import { categoryOfCachedPlace, categoryOfTourItem, isExcludedFromMap, MapCategoryCode } from './map-category.util';
import { PlaceCacheBboxSource } from './map-bbox.source';

/** MAP-BE-003 — 뷰포트 상한. 줌 레벨을 클라이언트에서 받는 대신 서버가 bbox 면적으로 판단한다
 *  (클라이언트마다 줌 정의가 달라도 서버 기준이 흔들리지 않게). 한국 전역이 대략 6°×6° 라
 *  25 deg² 는 "전국 한 화면" 정도 — 그보다 넓으면 지도 탐색이 아니라 전수 스캔에 가까워 거부한다. */
const BBOX_MAX_AREA_DEG2 = 25;
const BBOX_DEFAULT_LIMIT = 100;
const BBOX_MAX_LIMIT = 200;

/** TourAPI 좌표는 문자열로 오고 빈 문자열인 경우도 있어서, 숫자로 못 바꾸면 null 로 떨어뜨린다. */
function toNum(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 지도 마커/검색 결과의 공통 형태(001·002) — 프론트가 두 화면에서 같은 파서를 쓰게 통일. */
export interface MapPlaceItem {
  placeId: string;
  title: string | null;
  addr1: string | null;
  lat: number;
  lng: number;
  categoryCode: string;
  saved: boolean;
}

@Injectable()
export class MapService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly places: PlacesService,
    private readonly behavior: BehaviorLoggerService,
    private readonly bboxSource: PlaceCacheBboxSource,
  ) {}

  /**
   * MAP-BE-003 — 현재 지도 영역(bbox) 안의 장소 조회.
   *
   * ⚠️ 완료조건 중 "ACTIVE 장소만"은 **지금 소스로는 충족 불가**다(임의로 충족 처리하지 않음).
   * place_cache 에는 운영상태 컬럼이 없고(PlaceStatus/isSearchable 은 canonical Place master 에만
   * 있음), 그 master 는 아직 비어 있다. 지금 적용 가능한 유효성은 좌표 유효·숙박 제외·카테고리
   * 필터까지이며, 응답의 activeFilter 플래그로 이 상태를 그대로 노출한다 — Place master 전환
   * 시점에 status='ACTIVE' 조건이 붙으면서 완성된다.
   */
  async placesInBbox(
    userId: bigint,
    bbox: { swLat: number; swLng: number; neLat: number; neLng: number },
    categories: MapCategoryCode[],
    limit?: number,
  ) {
    const { swLat, swLng, neLat, neLng } = bbox;

    if (swLat >= neLat || swLng >= neLng) {
      throw new BadRequestException({
        code: 'VALIDATION',
        message: '남서(sw) 좌표는 북동(ne) 좌표보다 작아야 합니다',
        detail: { swLat, swLng, neLat, neLng },
      });
    }
    // 날짜변경선(경도 ±180 횡단)은 국내 서비스라 지원하지 않는다 — 위 sw<ne 검사로 이미 걸러지지만
    // 의도를 명시해 둔다(해외 확장 시 두 구간으로 쪼개는 처리가 필요).
    const areaDeg2 = (neLat - swLat) * (neLng - swLng);
    if (areaDeg2 > BBOX_MAX_AREA_DEG2) {
      throw new BadRequestException({
        code: 'BBOX_TOO_LARGE',
        message: '지도 영역이 너무 넓습니다. 확대 후 다시 시도해주세요',
        detail: { areaDeg2: Math.round(areaDeg2 * 100) / 100, maxAreaDeg2: BBOX_MAX_AREA_DEG2 },
      });
    }

    const effectiveLimit = Math.min(limit ?? BBOX_DEFAULT_LIMIT, BBOX_MAX_LIMIT);
    // limit+1 을 조회해서 "더 있었는지"(truncated)를 정확히 판단 — 카테고리 필터가 뒤에서 걸러내므로
    // 넉넉히 가져온 뒤 자른다(필터로 줄어든 걸 truncated 로 오인하지 않게 아래에서 재계산).
    const rows = await this.bboxSource.findInBbox({ swLat, swLng, neLat, neLng, take: effectiveLimit + 1 });

    const allowed = new Set<string>(categories);
    const seen = new Set<string>(); // MAP-BE-003 — 동일 place_id 중복 금지(PK 라 이미 유일하지만 방어)
    const filtered: typeof rows = [];
    for (const row of rows) {
      if (seen.has(row.contentId)) continue;
      if (row.lat == null || row.lng == null) continue;
      const categoryCode = categoryOfCachedPlace(row);
      if (isExcludedFromMap(categoryCode)) continue;
      if (!allowed.has(categoryCode as MapCategoryCode)) continue;
      seen.add(row.contentId);
      filtered.push(row);
    }

    const truncated = filtered.length > effectiveLimit;
    const page = truncated ? filtered.slice(0, effectiveLimit) : filtered;

    const savedIds = await this.savedIdSet(userId, page.map((r) => r.contentId));
    const items: MapPlaceItem[] = page.map((row) => ({
      placeId: row.contentId,
      title: row.title,
      addr1: row.addr1,
      lat: row.lat!,
      lng: row.lng!,
      categoryCode: categoryOfCachedPlace(row),
      saved: savedIds.has(row.contentId),
    }));

    this.behavior.fire({
      userId,
      action: 'MAP_ENTER',
      meta: { bbox, categories, resultCount: items.length, truncated },
    });

    return {
      items,
      total: items.length,
      truncated,
      ...this.bboxSource.meta, // source / coverage — 커버리지 한계를 프론트가 알 수 있게
      activeFilter: false, // 위 주석 참고 — Place master 전환 전까지 ACTIVE 필터 미적용
    };
  }

  /**
   * MAP-BE-001 — 초기 찜 마커. 기존 SavedPlace + place_cache 조인을 그대로 쓰고 지도 규칙만 적용.
   * 제외: ACCOMMODATION(004 정책), 좌표 없음(=마커를 찍을 수 없음), place_cache 에 아직 없는 장소
   * (찜은 했지만 상세를 한 번도 안 본 경우 — 좌표 "미확인"이라 마커 대상 아님).
   * 찜이 0건이면 빈 배열이 정상(에러 아님).
   */
  async savedMarkers(userId: bigint, categories: MapCategoryCode[]): Promise<{ items: MapPlaceItem[]; total: number }> {
    const saves = await this.prisma.savedPlace.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } });
    if (!saves.length) return { items: [], total: 0 };

    const cached = await this.prisma.placeCache.findMany({
      where: { contentId: { in: saves.map((s) => s.contentId) } },
      select: { contentId: true, title: true, addr1: true, lat: true, lng: true, source: true, contentTypeId: true, placeType: true },
    });
    const byId = new Map(cached.map((c) => [c.contentId, c]));
    const allowed = new Set<string>(categories);

    const items: MapPlaceItem[] = [];
    for (const save of saves) {
      const place = byId.get(save.contentId);
      if (!place || place.lat == null || place.lng == null) continue; // 좌표 미확인 → 마커 제외
      const categoryCode = categoryOfCachedPlace(place);
      if (isExcludedFromMap(categoryCode)) continue; // 숙박 제외
      if (!allowed.has(categoryCode as MapCategoryCode)) continue; // 004 카테고리 필터
      items.push({
        placeId: place.contentId,
        title: place.title,
        addr1: place.addr1,
        lat: place.lat,
        lng: place.lng,
        categoryCode,
        saved: true,
      });
    }

    this.behavior.fire({ userId, action: 'MAP_ENTER', meta: { markerCount: items.length } });
    return { items, total: items.length };
  }

  /**
   * MAP-BE-002/004 — 지도 검색. 기존 PlacesService.search()(TourAPI 프록시, 캐시·쿼터 가드 포함)를
   * 그대로 재사용하고 지도 공통형식으로 변환한다. /search/* 는 지역·축제·유저·다이어리 전용이라
   * 장소 검색에는 못 쓴다(감사 결과).
   *
   * ⚠️ 숙박/무좌표/카테고리 필터를 서버에서 걸러내므로 요청 rows 보다 적게 나올 수 있다(합의된 계약).
   */
  async search(
    userId: bigint,
    q: string,
    categories: MapCategoryCode[],
    rows: string,
  ): Promise<{ items: MapPlaceItem[]; total: number }> {
    const result = await this.places.search(q, undefined, rows);
    const allowed = new Set<string>(categories);

    const raw = result.items.filter((item) => {
      const categoryCode = categoryOfTourItem(item);
      if (isExcludedFromMap(categoryCode)) return false;
      if (!allowed.has(categoryCode as MapCategoryCode)) return false;
      return item.mapy != null && item.mapx != null && item.mapy !== '' && item.mapx !== '';
    });

    const savedIds = await this.savedIdSet(userId, raw.map((i) => String(i.contentid)));
    const items: MapPlaceItem[] = raw.map((item) => ({
      placeId: String(item.contentid),
      title: item.title ?? null,
      addr1: item.addr1 ?? null,
      lat: Number(item.mapy), // TourAPI: mapy=위도, mapx=경도
      lng: Number(item.mapx),
      categoryCode: categoryOfTourItem(item),
      saved: savedIds.has(String(item.contentid)),
    }));

    this.behavior.fire({ userId, action: 'MAP_SEARCH', meta: { q, categories, resultCount: items.length } });
    return { items, total: items.length };
  }

  /**
   * MAP-BE-005/009/015 — 장소 상세 enrich. 기존 /places/:id 응답은 손대지 않고(무회귀) 지도에 필요한
   * 필드만 얹는 래퍼다.
   *  - saved: 찜 여부
   *  - distanceKm: 현위치(lat/lng)가 오면 haversine, 안 오면 **필드 자체를 생략**(0km 와 혼동 방지)
   *  - diaryCount: 이 장소를 방문한 공개·완료 다이어리 수(015 — completed + public + 미삭제)
   */
  async placeDetail(userId: bigint, placeId: string, from?: { lat: number; lng: number }) {
    const detail = await this.places.detail(placeId, undefined);

    const [saved, diaryCount, cached] = await Promise.all([
      this.prisma.savedPlace
        .findUnique({ where: { userId_contentId: { userId, contentId: placeId } } })
        .then((r) => r != null),
      this.diaryCount(placeId),
      this.prisma.placeCache.findUnique({
        where: { contentId: placeId },
        select: { lat: true, lng: true, source: true, contentTypeId: true, placeType: true },
      }),
    ]);

    // 좌표·카테고리는 TourAPI 상세 우선, 없으면 place_cache 폴백.
    // 폴백이 필요한 이유가 둘 있다: ① 카카오 장소(kakao_ 접두)는 TourAPI detail 로 아예 조회가 안 돼
    // 좌표가 영영 안 나옴 ② TourAPI 장애 시 detail 이 degraded 로 빈 값이 될 수 있음.
    // 좌표가 없으면 거리(009)·길찾기(P4)가 통째로 불가능해지므로 캐시에 있는 값이라도 쓴다.
    const lat = toNum(detail.common?.mapy) ?? cached?.lat ?? null;
    const lng = toNum(detail.common?.mapx) ?? cached?.lng ?? null;

    const categoryCode = detail.common
      ? categoryOfTourItem(detail.common)
      : cached
        ? categoryOfCachedPlace(cached)
        : 'OTHER';
    this.behavior.fire({ userId, action: 'PLACE_DETAIL_VIEW', contentId: placeId, categoryCode });

    return {
      ...detail,
      placeId,
      lat,
      lng,
      categoryCode,
      saved,
      diaryCount,
      // 현위치를 안 줬으면 distanceKm 키 자체가 없음(계약: "미제공"과 0km 구분)
      ...(from && lat != null && lng != null
        ? { distanceKm: Math.round(haversineKm(from, { lat, lng }) * 100) / 100 }
        : {}),
    };
  }

  /**
   * MAP-BE-005/015 — 이 장소를 방문한 "공개된 완료 다이어리" 수.
   * TripItem 의 자동매칭(placeContentId)/사용자확정(confirmedPlaceContentId) 둘 다 인정하고,
   * 제외된 기록(isExcluded)은 빼고, 같은 트립이 여러 번 들르면 1로 센다(distinct tripId).
   */
  private async diaryCount(placeId: string): Promise<number> {
    // ⚠️ TripItem 은 스칼라 FK 정책(§3-2)이라 `trip: {...}` 관계 필터를 쓸 수 없다 — tripId 를 먼저
    // 모으고 Trip 을 별도로 거른다(관계를 안 쓰는 이 코드베이스의 기존 조인 패턴과 동일).
    const items = await this.prisma.tripItem.findMany({
      where: {
        isExcluded: false,
        OR: [{ placeContentId: placeId }, { confirmedPlaceContentId: placeId }],
      },
      select: { tripId: true },
      distinct: ['tripId'],
    });
    if (!items.length) return 0;

    return this.prisma.trip.count({
      where: {
        id: { in: items.map((i) => i.tripId) },
        status: 'completed',
        visibility: 'public',
        isDeleted: false,
      },
    });
  }

  private async savedIdSet(userId: bigint, contentIds: string[]): Promise<Set<string>> {
    if (!contentIds.length) return new Set();
    const rows = await this.prisma.savedPlace.findMany({
      where: { userId, contentId: { in: contentIds } },
      select: { contentId: true },
    });
    return new Set(rows.map((r) => r.contentId));
  }
}
