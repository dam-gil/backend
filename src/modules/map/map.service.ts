import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PlacesService } from '../places/places.service';
import { BehaviorLoggerService } from '../../common/behavior/behavior-logger.service';
import { haversineKm } from '../recommend/course-router';
import { categoryOfCachedPlace, categoryOfTourItem, isExcludedFromMap, MAP_CATEGORIES, MapCategoryCode } from './map-category.util';
import { PlaceCategoryCode } from '../recommend/tag-rules';
import { PlaceCacheBboxSource } from './map-bbox.source';
import { BlockFilterService } from '../../common/moderation/block-filter.service';
import { S3Service } from '../../integrations/s3/s3.service';
import { PRIVATE_MEDIA_CACHE_CONTROL, S3_PRESIGN_TTL_SECONDS } from '../media/media.constants';
import { compareDiaryRank, MAP_DIARY_RANK_DAMPING, MAP_DIARY_SIGNALS, scoreDiary } from './map-diary-rank';
import { buildNavigateParams, MapDirectionsService, TravelMode } from './map-directions.service';
import { LatLng } from '../../integrations/kakao-mobility/kakao-mobility.service';
import { PUBLIC_DIARY_FILTER } from '../../common/trip/public-diary.filter';
import { CacheService } from '../../common/cache/cache.service';
import { KakaoLocalService, KakaoPlace } from '../../integrations/kakao-local/kakao-local.service';
import {
  bboxCellKey,
  cacheRowToPoint,
  categoryOfKakaoPlace,
  isSamePlaceInBbox,
  kakaoGroupCodesFor,
  kakaoToPoint,
  toKakaoRaw,
  usableKakaoPlaces,
} from './map-bbox-live';
import { haversineMeters, mergeSearchResults, type MergeInput, type MergedItem } from './map-search-merge';
import { normalizeKakaoPlaceType } from '../places/place-type.util';
import { KAKAO_PLACE_TYPE_TO_CATEGORY } from './map-category.util';

/** 지도 검색 결과 1건 — 병합 결과에 찜 여부만 얹은 형태. */
export type MapSearchItem = MergedItem & { saved: boolean };

/** MAP-BE-003 — 뷰포트 상한. 줌 레벨을 클라이언트에서 받는 대신 서버가 bbox 면적으로 판단한다
 *  (클라이언트마다 줌 정의가 달라도 서버 기준이 흔들리지 않게). 한국 전역이 대략 6°×6° 라
 *  25 deg² 는 "전국 한 화면" 정도 — 그보다 넓으면 지도 탐색이 아니라 전수 스캔에 가까워 거부한다. */
const BBOX_MAX_AREA_DEG2 = 25;

/**
 * MAP-BE-016 — **라이브 카카오 조회를 태우는 줌 임계.** 이 면적 이하(한 변 약 10km, 대략 z13 이상
 * 줌인)일 때만 카카오를 때린다.
 *
 * 왜 면적인가: 서버는 줌 레벨을 받지 않는다(프론트가 bbox 4좌표만 보낸다). 계약을 바꾸지 않고
 * 같은 판정을 하려면 면적이 자연스럽다.
 *
 * 왜 0.01 인가: 카카오 category.json 의 **45건은 "면적당 개수"가 아니라 절대 상한**이라 면적이
 * 커질수록 화면 대비 밀도가 급락한다. 10km 사방에 45개면 1.5km 당 1개 수준이라 "빈 지도"로 보이고
 * 호출만 3배 쓴다. 그 이상 줌아웃에서는 기존 place_cache 결과만 주고 coverage:'partial' 을 유지한다.
 */
const BBOX_LIVE_MAX_AREA_DEG2 = 0.01;

/** 카카오 category.json 페이지 상한(1~3, page 당 15건) → 카테고리당 최대 45건. */
const KAKAO_RECT_MAX_PAGES = 3;

/** 셀 캐시 TTL — 팬/줌 반복 시 같은 격자를 다시 때리지 않게. 짧게 둬서 신선도도 지킨다. */
const BBOX_LIVE_CACHE_TTL_SEC = 600;
const BBOX_DEFAULT_LIMIT = 100;
const BBOX_MAX_LIMIT = 200;

/**
 * MAP-BE-014-④ — 결과 집합의 대표 regionId(최빈값). 행동로그에 raw 좌표 대신 넣는 지역 축으로,
 * 개인화(SEARCH-DATA 관심 profile)에 실제로 쓸모 있는 건 좌표가 아니라 region 이라서다.
 * **이미 조회해 온 row 만 훑으므로 추가 쿼리가 없다** — 비싸면 그냥 null 로 두는 게 낫다는 판단.
 */
function dominantRegionId(rows: { regionId?: number | null }[]): number | null {
  const counts = new Map<number, number>();
  for (const r of rows) {
    if (r.regionId == null) continue;
    counts.set(r.regionId, (counts.get(r.regionId) ?? 0) + 1);
  }
  let best: number | null = null;
  let bestCount = 0;
  for (const [regionId, n] of counts) {
    if (n > bestCount) {
      best = regionId;
      bestCount = n;
    }
  }
  return best;
}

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
  /**
   * MAP-BE-016 — **라이브 카카오 마커에만** 붙는다(캐시 항목은 undefined).
   * 이 마커는 place_cache 에 없어서 tap 하면 상세가 503 이므로, 프론트가 tap 시점에
   * `POST /places/from-kakao` 로 승격시킨 뒤 `GET /map/places/{contentId}` 를 불러야 한다.
   * 그때 넘길 raw 를 여기 동봉한다(서버가 상태를 들고 있지 않아도 되게).
   */
  kakaoRaw?: ReturnType<typeof toKakaoRaw>;
}

@Injectable()
export class MapService {
  private readonly logger = new Logger(MapService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly places: PlacesService,
    private readonly behavior: BehaviorLoggerService,
    private readonly bboxSource: PlaceCacheBboxSource,
    private readonly blockFilter: BlockFilterService,
    private readonly s3: S3Service,
    private readonly directions: MapDirectionsService,
    private readonly kakao: KakaoLocalService,
    private readonly cache: CacheService,
  ) {}

  /**
   * MAP-BE-010/011/012 — 길찾기. 미지원 수단은 MapDirectionsService 가 외부 호출 없이 즉시
   * unsupported 로 돌려준다(에러 아님).
   *
   * 개인정보: 행동로그에는 **좌표를 남기지 않는다** — 도착지 placeId 와 mode 만 기록해서
   * "현위치는 경로 계산에만 쓰고 장기 보관 금지"(DATA-009-④)를 지킨다.
   */
  async getDirections(
    userId: bigint,
    origin: LatLng,
    destination: LatLng & { placeId?: string },
    mode: TravelMode,
  ) {
    const result = await this.directions.getDirections(origin, destination, mode);
    // 축 보강(014-②)은 응답 경로를 막지 않게 fire-and-forget — place_cache 조회가 느리거나 실패해도
    // 길찾기 자체는 이미 끝났다(social.service.logPlaceBehavior 와 동일 패턴).
    void this.logRouteBehavior(userId, 'ROUTE_REQUEST', destination.placeId, {
      mode,
      supported: result.supported,
      routeCount: result.routes.length,
    });
    return result;
  }

  /**
   * MAP-BE-013 — 외부 안내 연결. 안내 시작 전에 수단 지원 여부를 확인하고, 자체 turn-by-turn 은
   * 만들지 않고 카카오내비 앱/웹 파라미터만 생성한다. NAVIGATION_START 기록은 best-effort —
   * 로그 적재가 실패해도 안내 연결 자체는 성공해야 한다(§2-6).
   */
  async navigate(userId: bigint, destination: LatLng & { placeId?: string }, mode: TravelMode) {
    // MAP-BE-013 — 딥링크의 목적지 라벨. 예전에는 항상 undefined 를 넘겨서 안내 화면에 실제 장소명
    // 대신 fallback("목적지")만 떴다. placeId 가 오면(선택 필드다) 캐시에서 이름을 채운다.
    // 조회는 행동로그 축 보강과 **같은 한 번**으로 끝낸다 — 결과를 아래로 넘겨 중복 쿼리를 만들지 않는다.
    const place = await this.lookupRoutePlace(destination.placeId);
    // 지원수단 판정은 buildNavigateParams 내부(NAVIGATE_SUPPORTED_MODES)에서 한다 — 예전에는
    // directions.isSupported(=모빌리티 REST 제약, CAR 뿐)를 넘겨서 도보·대중교통까지 막혔다.
    const params = buildNavigateParams(destination, place?.title ?? undefined, mode);
    void this.logRouteBehavior(userId, 'NAVIGATION_START', destination.placeId, { mode, supported: params.supported }, place);
    return params;
  }

  /**
   * placeId 로 캐시 장소 1건 조회 — 딥링크 라벨(title)과 행동로그 축(category/region)을 한 번에 얻는다.
   * placeId 가 없거나 조회가 실패하면 null 을 돌려 호출부가 각자 graceful 하게 처리한다
   * (안내 연결이 이름 조회 때문에 실패하면 안 된다 — §2-6 best-effort).
   */
  private async lookupRoutePlace(placeId: string | undefined) {
    if (!placeId) return null;
    try {
      return await this.prisma.placeCache.findUnique({
        where: { contentId: placeId },
        select: { title: true, source: true, contentTypeId: true, placeType: true, regionId: true },
      });
    } catch {
      return null; // 캐시 조회 실패는 무시 — 좌표 이동은 그대로 되고 라벨만 fallback 이 된다
    }
  }

  /**
   * 길찾기 계열 행동 적재(014-②) — place_id 로 categoryCode/regionId 축을 보강한다.
   * ⚠️ 좌표는 절대 넣지 않는다(DATA-009-④). 축 보강 조회가 실패해도 액션 자체는 남긴다.
   */
  private async logRouteBehavior(
    userId: bigint,
    action: 'ROUTE_REQUEST' | 'NAVIGATION_START',
    placeId: string | undefined,
    meta: Record<string, unknown>,
    /** 호출부가 이미 조회했으면 그대로 쓴다(navigate 는 딥링크 라벨용으로 먼저 조회한다) — 같은 행을 두 번 읽지 않으려고. */
    prefetched?: Awaited<ReturnType<MapService['lookupRoutePlace']>>,
  ) {
    let categoryCode: string | null = null;
    let regionId: number | null = null;
    const cached = prefetched !== undefined ? prefetched : await this.lookupRoutePlace(placeId);
    if (cached) {
      categoryCode = categoryOfCachedPlace(cached);
      regionId = cached.regionId;
    }
    await this.behavior.log({ userId, action, contentId: placeId ?? null, categoryCode, regionId, meta });
  }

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

    // ── MAP-BE-016 라이브 카카오 조회 ──────────────────────────────────────
    // place_cache 는 "조회된 적 있는 장소"만 쌓이는 캐시라 줌인한 화면 대부분이 비어 있다
    // (실측: 1,019건이 0.1도 셀 291개에 분산 = 셀당 평균 3.5개). 줌인 상태에서만 카카오를 얹어
    // 그 빈 곳을 메운다. **결과는 저장하지 않는다(ephemeral)** — 팬/줌마다 수십 건씩 write-through
    // 하면 place_cache 가 "사용자가 본 적 있는 장소" 의미를 잃고 무한 팽창한다. tap 한 것만
    // 프론트가 POST /places/from-kakao 로 승격시킨다(그래야 상세·찜·관련 다이어리가 붙는다).
    const liveKakao = await this.fetchLiveKakao(bbox, categories, areaDeg2);

    // 캐시 항목을 먼저 확정하고, 라이브는 **캐시에 없는 것만** 뒤에 붙인다(중복 제거).
    // 캐시 쪽을 대표로 두는 이유: 이미 contentId 가 있어 상세·찜이 바로 되고, TourAPI 항목이면
    // 소개·사진까지 붙는다. 라이브는 그걸 대체하는 게 아니라 **빈 곳을 채우는** 역할이다.
    const cachePoints = filtered.map((r) => cacheRowToPoint(r));
    const liveNew = liveKakao.filter((k: KakaoPlace) => {
      // 라이브 항목도 캐시 행과 **똑같은 카테고리 게이트**를 통과해야 한다. group code 를 요청
      // 카테고리에서 파생해 보내므로 정상 응답이면 다 통과하지만, 카카오가 요청과 다른 코드를
      // 섞어 주더라도(또는 매핑이 나중에 바뀌더라도) 숙박이나 미선택 카테고리가 새지 않게 막는다.
      const code = categoryOfKakaoPlace(k);
      if (isExcludedFromMap(code as PlaceCategoryCode)) return false;
      if (!allowed.has(code as MapCategoryCode)) return false;
      const kp = kakaoToPoint(k);
      return !cachePoints.some((c) => isSamePlaceInBbox(c, kp));
    });

    const combined: { row?: (typeof filtered)[number]; live?: KakaoPlace }[] = [
      ...filtered.map((row) => ({ row })),
      ...liveNew.map((live: KakaoPlace) => ({ live })),
    ];
    const truncated = combined.length > effectiveLimit;
    const page = truncated ? combined.slice(0, effectiveLimit) : combined;

    // 찜 판정은 contentId 로 한다 — 라이브 마커도 `kakao_{id}` 라 **예전에 찜해 둔 장소면 매칭된다**
    // (그 장소는 찜 시점에 이미 place_cache 에 같은 contentId 로 승격돼 있다). 한 번도 안 찜한
    // 새 장소가 false 인 건 정상이다(안 찜했으니까).
    const pageIds = page.map((e) => (e.row ? e.row.contentId : `kakao_${e.live!.id}`));
    const savedIds = await this.savedIdSet(userId, pageIds);

    const items: MapPlaceItem[] = page.map((e) => {
      if (e.row) {
        const row = e.row;
        return {
          placeId: row.contentId,
          title: row.title,
          addr1: row.addr1,
          lat: row.lat!,
          lng: row.lng!,
          categoryCode: categoryOfCachedPlace(row),
          saved: savedIds.has(row.contentId),
        };
      }
      const k = e.live!;
      const placeId = `kakao_${k.id}`;
      return {
        placeId,
        title: k.place_name ?? null,
        addr1: k.road_address_name || k.address_name || null,
        lat: Number(k.y),
        lng: Number(k.x),
        categoryCode: categoryOfKakaoPlace(k),
        saved: savedIds.has(placeId),
        // tap 시 POST /places/from-kakao 에 그대로 넘길 raw — 라이브 항목에만 붙는다.
        // 캐시 항목은 이미 place_cache 에 있어서 승격이 필요 없다(그래서 undefined).
        kakaoRaw: toKakaoRaw(k),
      };
    });

    // ⚠️ bbox 원본 좌표는 로그에 남기지 않는다 — P5 에서 정한 "좌표 원본 미적재"(DATA-009-④)와
    // 정합. 뷰포트는 현위치만큼 민감하진 않아도 "사용자가 어디를 보고 있는지"가 영구 적재되는 건
    // 같은 계열 문제고, 무엇보다 같은 트랙 안에서 규칙이 갈리면 안 된다.
    // 대신 개인화(014-④ SEARCH-DATA 관심 profile)에 실제로 쓸모 있는 축은 raw 좌표가 아니라
    // region 이므로, **이미 조회해 온 row 에서** 대표 regionId 를 뽑아 넣는다(추가 쿼리 0).
    this.behavior.fire({
      userId,
      action: 'MAP_ENTER',
      regionId: dominantRegionId(rows),
      meta: { categories, resultCount: items.length, truncated },
    });
    this.fireFilterEvent(userId, categories, dominantRegionId(rows));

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
      // regionId 는 행동로그 축(014-②)용 — 좌표 대신 넣는 값이라 여기서 같이 가져온다(추가 쿼리 0).
      select: { contentId: true, title: true, addr1: true, lat: true, lng: true, source: true, contentTypeId: true, placeType: true, regionId: true },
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

    this.behavior.fire({
      userId,
      action: 'MAP_ENTER',
      regionId: dominantRegionId(cached),
      meta: { markerCount: items.length, categories },
    });
    this.fireFilterEvent(userId, categories, dominantRegionId(cached));
    return { items, total: items.length };
  }

  /**
   * MAP-BE-004/014 — 카테고리 필터 행동. "전체(7종)"는 필터를 안 건 것과 같으므로 그때는 안 쏜다
   * (안 그러면 모든 지도 조회가 MAP_FILTER 를 남겨 신호가 무의미해진다).
   */
  private fireFilterEvent(userId: bigint, categories: MapCategoryCode[], regionId: number | null) {
    if (categories.length >= MAP_CATEGORIES.length) return;
    this.behavior.fire({
      userId,
      action: 'MAP_FILTER',
      regionId,
      categoryCode: categories.length === 1 ? categories[0] : null, // 단일 선택일 때만 축으로 확정
      meta: { categories },
    });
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
    from?: { lat: number; lng: number },
  ): Promise<{ items: MapSearchItem[]; total: number; degradedSources: string[] }> {
    // 두 소스를 **병렬로** 친다. 한쪽이 죽어도 다른쪽 결과는 그대로 내보낸다(결정 S-3 의 부분 격리와
    // 같은 원칙) — 어느 쪽이 빠졌는지는 degradedSources 로 알린다.
    const [tourRes, kakaoRes] = await Promise.allSettled([
      this.places.search(q, undefined, rows),
      // 좌표는 distance 를 받기 위해 넘긴다. 조회 자체는 정확도순이다(sort 를 안 보냄) —
      // 거리순으로 조회하면 size 15 를 현위치 근처 무관 상호가 채워 정작 찾는 곳이 안 나온다.
      this.places.nearbySearch(q, {
        lat: from ? String(from.lat) : undefined,
        lng: from ? String(from.lng) : undefined,
        size: 15,
      }),
    ]);

    const degradedSources: string[] = [];
    if (tourRes.status === 'rejected') degradedSources.push('tour');
    if (kakaoRes.status === 'rejected') degradedSources.push('kakao');

    const allowed = new Set<string>(categories);
    const passes = (code: string) => !isExcludedFromMap(code as never) && allowed.has(code);
    const distTo = (lat: number, lng: number) =>
      from ? Math.round(haversineMeters(from, { lat, lng })) : null;

    const tour: MergeInput[] =
      tourRes.status === 'fulfilled'
        ? tourRes.value.items
            .filter((i) => i.mapy != null && i.mapx != null && i.mapy !== '' && i.mapx !== '')
            .map((i) => ({
              id: String(i.contentid),
              title: i.title ?? '',
              addr1: i.addr1 ?? null,
              lat: Number(i.mapy), // TourAPI: mapy=위도, mapx=경도
              lng: Number(i.mapx),
              categoryCode: categoryOfTourItem(i),
              distanceMeters: distTo(Number(i.mapy), Number(i.mapx)),
            }))
            .filter((i) => passes(i.categoryCode))
        : [];

    const kakao: MergeInput[] =
      kakaoRes.status === 'fulfilled'
        ? kakaoRes.value.items
            .filter((i) => i.lat != null && i.lng != null)
            .map((i) => ({
              id: i.kakaoId,
              title: i.placeName ?? '',
              addr1: i.roadAddressName ?? i.addressName ?? null,
              lat: i.lat as number,
              lng: i.lng as number,
              // 라이브 카카오 결과도 place_cache 행과 **같은 매핑**을 태운다 — 그래야 숙박(AD5)이
              // 여기서도 ACCOMMODATION 이 돼 지도에서 빠진다(결정 S-1 일관).
              categoryCode:
                KAKAO_PLACE_TYPE_TO_CATEGORY[normalizeKakaoPlaceType(i.categoryGroupCode)] ?? 'OTHER',
              // 카카오가 준 값 우선. 좌표를 안 줬으면 카카오도 안 주므로 그때는 null 이다.
              distanceMeters: i.distanceMeters ?? distTo(i.lat as number, i.lng as number),
            }))
            .filter((i) => passes(i.categoryCode))
        : [];

    const merged = mergeSearchResults(tour, kakao);

    // 찜 여부는 대표 placeId 기준 — 카카오 단독 항목은 kakao_ 접두가 붙은 형태로 저장돼 있다.
    const savedIds = await this.savedIdSet(userId, merged.map((m) => m.placeId));
    const items: MapSearchItem[] = merged.map((m) => ({ ...m, saved: savedIds.has(m.placeId) }));

    this.behavior.fire({
      userId,
      action: 'MAP_SEARCH',
      categoryCode: categories.length === 1 ? categories[0] : null, // 단일 선택일 때만 축으로 확정(014-②)
      meta: { q, categories, resultCount: items.length, degradedSources },
    });
    this.fireFilterEvent(userId, categories, null); // 검색에도 카테고리 필터가 걸릴 수 있음(004)
    return { items, total: items.length, degradedSources };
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
      this.diaryCount(placeId, userId),
      this.prisma.placeCache.findUnique({
        where: { contentId: placeId },
        select: { lat: true, lng: true, source: true, contentTypeId: true, placeType: true, regionId: true },
      }),
    ]);

    // 좌표·카테고리는 TourAPI 상세 우선, 없으면 place_cache 폴백.
    // 폴백이 필요한 이유가 둘 있다: ① 카카오 장소(kakao_ 접두)는 TourAPI detail 로 아예 조회가 안 돼
    // 좌표가 영영 안 나옴 ② TourAPI 장애 시 detail 이 degraded 로 빈 값이 될 수 있음.
    // 좌표가 없으면 거리(009)·길찾기(P4)가 통째로 불가능해지므로 캐시에 있는 값이라도 쓴다.
    const lat = toNum(detail.common?.mapy) ?? cached?.lat ?? null;
    const lng = toNum(detail.common?.mapx) ?? cached?.lng ?? null;

    // 카카오 장소는 **캐시 판정을 먼저** 쓴다. 카카오 행은 contentTypeId 가 없고(NULL) 수집 시점
    // lane 이 placeType(cafe/food)에만 남는데, categoryOfTourItem 은 contenttypeid 로만 판단해서
    // 전부 OTHER 로 떨어뜨린다 — 카카오 상세가 common 을 채우게 된 뒤로는 이 순서가 아니면
    // 카페·음식점이 지도 카테고리 필터에서 통째로 사라진다(운영 기준 95건).
    const categoryCode =
      cached?.source === 'kakao'
        ? categoryOfCachedPlace(cached)
        : detail.common
          ? categoryOfTourItem(detail.common)
          : cached
            ? categoryOfCachedPlace(cached)
            : 'OTHER';
    this.behavior.fire({
      userId,
      action: 'PLACE_DETAIL_VIEW',
      contentId: placeId, // 014-② place_id
      categoryCode,
      regionId: cached?.regionId ?? null, // 위에서 이미 조회한 row 재사용(추가 쿼리 0)
    });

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
  private async diaryCount(placeId: string, viewerId: bigint): Promise<number> {
    return (await this.relatedTrips(placeId, viewerId)).length;
  }

  /**
   * MAP-BE-016 — bbox 라이브 카카오 카테고리 조회.
   *
   * 게이팅: `areaDeg2 > BBOX_LIVE_MAX_AREA_DEG2` 면 **아예 호출하지 않는다**(줌아웃에선 45건이
   * 화면 대비 무의미하고 호출만 낭비된다 — 상수 주석 참고). 대응 카카오 코드가 없는 카테고리
   * (ACTIVITY·OTHER)만 고른 요청도 group code 가 비어 호출이 0이다.
   *
   * 셀 캐시: 반올림한 bbox + 카테고리 집합을 키로 10분 캐싱한다. 지도를 조금씩 미는 동안 같은
   * 키가 되어 카카오 호출이 반복되지 않는다.
   *
   * 장애 격리: 카카오가 죽어도 **지도가 죽으면 안 된다.** 실패는 삼키고 빈 배열로 떨어뜨려
   * place_cache 결과만 그대로 내보낸다(coverage 는 이미 'partial' 이라 계약도 안 깨진다).
   */
  private async fetchLiveKakao(
    bbox: { swLat: number; swLng: number; neLat: number; neLng: number },
    categories: MapCategoryCode[],
    areaDeg2: number,
  ): Promise<KakaoPlace[]> {
    if (areaDeg2 > BBOX_LIVE_MAX_AREA_DEG2) return [];
    const groupCodes = kakaoGroupCodesFor(categories);
    if (!groupCodes.length) return [];

    const key = bboxCellKey(bbox, groupCodes);
    try {
      const hit = await this.cache.get<KakaoPlace[]>(key);
      if (hit) return hit;
    } catch {
      /* 캐시 장애는 무시하고 원본 조회로 간다 */
    }

    const collected: KakaoPlace[] = [];
    const seen = new Set<string>(); // 카카오 id 기준 — 코드가 겹쳐 같은 장소가 두 번 올 수 있다
    try {
      for (const code of groupCodes) {
        for (let pageNo = 1; pageNo <= KAKAO_RECT_MAX_PAGES; pageNo++) {
          const res = await this.kakao.searchByCategoryInRect(code, bbox, pageNo);
          for (const k of usableKakaoPlaces(res.items)) {
            if (seen.has(k.id)) continue;
            seen.add(k.id);
            collected.push(k);
          }
          // is_end 면 다음 페이지는 빈 응답이다 — 호출을 낭비하지 않는다.
          if (res.isEnd || res.items.length === 0) break;
        }
      }
    } catch (e) {
      // 일부 카테고리라도 모였으면 그건 살려서 쓴다(전부 버리면 부분 장애가 전체 장애가 된다).
      this.logger.warn(`bbox 라이브 카카오 조회 실패(부분 결과 ${collected.length}건 사용): ${(e as Error).message}`);
    }

    if (collected.length) {
      try {
        await this.cache.set(key, collected, BBOX_LIVE_CACHE_TTL_SEC);
      } catch {
        /* 캐시 저장 실패는 응답에 영향 없음 */
      }
    }
    return collected;
  }

  /**
   * MAP-BE-008/015 — 이 장소를 방문한 "공개된 완료 다이어리" 목록(정렬 전 원본).
   *
   * ⚠️ 상세의 diaryCount(005)와 관련 다이어리 목록(008)이 **반드시 같은 필터를 쓰도록** 여기 하나로
   * 모았다. 예전엔 diaryCount 가 탈퇴 작성자를 안 걸러서, "작성자는 탈퇴했는데 트립은 남은" 상태
   * (P4 설계상 tombstone 이 먼저 확정되고 diary target 이 실패하면 실제로 생길 수 있다)에서
   * 개수와 목록 길이가 어긋날 수 있었다.
   *
   * 필터: 기록이 그 장소를 가리킴(자동매칭 또는 사용자확정, 제외되지 않은 기록) → 트립이
   * completed + public + 미삭제 → 작성자가 탈퇴하지 않음 → 요청자와 상호 차단 아님.
   */
  private async relatedTrips(placeId: string, viewerId: bigint) {
    // TripItem 은 스칼라 FK 정책(§3-2)이라 `trip: {...}` 관계 필터를 쓸 수 없다 — tripId 를 먼저
    // 모으고 Trip 을 별도로 거른다(관계를 안 쓰는 이 코드베이스의 기존 조인 패턴과 동일).
    const items = await this.prisma.tripItem.findMany({
      where: {
        isExcluded: false,
        OR: [{ placeContentId: placeId }, { confirmedPlaceContentId: placeId }],
      },
      select: { tripId: true },
      distinct: ['tripId'],
    });
    if (!items.length) return [];

    const trips = await this.prisma.trip.findMany({
      where: {
        id: { in: items.map((i) => i.tripId) },
        ...PUBLIC_DIARY_FILTER,
        // 차단 제외는 BlockFilterService 단일 소스에서(2026-09-17 수렴). 동작은 종전과 동일.
        AND: await this.blockFilter.excludeBlockedAuthors(viewerId),
      },
      select: { id: true, userId: true, title: true, coverMediaId: true, publishedAt: true, likeCount: true, saveCount: true },
    });
    if (!trips.length) return [];

    // 탈퇴 작성자 제외 — User 도 관계 없이 별도 조회(스칼라 FK 정책)
    const authors = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(trips.map((t) => t.userId))] }, deletedAt: null, status: 'active' },
      select: { id: true, nickname: true },
    });
    const authorById = new Map(authors.map((a) => [a.id, a]));

    return trips
      .filter((t) => authorById.has(t.userId))
      .map((t) => ({ ...t, authorNickname: authorById.get(t.userId)!.nickname }));
  }

  /**
   * MAP-BE-008 — 장소별 관련 다이어리 목록(랭킹 + 페이지네이션).
   * 랭킹 신호 현황과 한계는 map-diary-rank.ts 주석 참고 — 응답 signals 로도 노출한다.
   */
  async relatedDiaries(viewerId: bigint, placeId: string, page = 1, pageSize = 20) {
    const trips = await this.relatedTrips(placeId, viewerId);

    const ranked = trips
      .map((t) => ({
        ...t,
        // save 는 SavedDiary 신설로 실집계(가중치 5). view 는 아직 미집계라 0 — signals 로 그 사실을 노출한다.
        relevanceScore: scoreDiary({ likeCount: t.likeCount, saveCount: t.saveCount }),
      }))
      .sort(compareDiaryRank);

    const total = ranked.length;
    const pageItems = ranked.slice((page - 1) * pageSize, page * pageSize);

    // 썸네일: 표지 미디어의 thumbKey presign(기존 listPublic 패턴 그대로, ready 인 것만)
    const coverIds = pageItems.map((t) => t.coverMediaId).filter((id): id is bigint => id != null);
    const covers = coverIds.length
      ? await this.prisma.media.findMany({
          where: { id: { in: coverIds }, status: 'ready' },
          select: { id: true, thumbKey: true },
        })
      : [];
    const thumbById = new Map(
      await Promise.all(
        covers
          .filter((m): m is typeof m & { thumbKey: string } => !!m.thumbKey)
          .map(async (m) => [m.id.toString(), await this.s3.presignGet(m.thumbKey, S3_PRESIGN_TTL_SECONDS, PRIVATE_MEDIA_CACHE_CONTROL)] as const),
      ),
    );

    // MAP-BE-014 — 관련 다이어리가 화면에 노출된 사실을 남긴다(best-effort). 이 로그가 나중에
    // 시청/노출 신호의 원천이 될 수 있지만, 그걸 랭킹 신호로 집계하는 건 search 트랙 소관이다.
    this.behavior.fire({
      userId: viewerId,
      action: 'DIARY_IMPRESSION',
      contentId: placeId, // 014-③ — 추천이 시작된 place_id
      meta: { diaryIds: pageItems.map((t) => t.id.toString()), page }, // 014-③ — 노출된 diary_id 목록
    });

    // 뷰어가 이미 저장해 둔 다이어리인지 — 장소 찜의 saved 와 같은 패턴(페이지 항목만 한 번에 조회).
    const savedIds = pageItems.length
      ? new Set(
          (
            await this.prisma.savedDiary.findMany({
              where: { userId: viewerId, tripId: { in: pageItems.map((t) => t.id) } },
              select: { tripId: true },
            })
          ).map((r) => r.tripId.toString()),
        )
      : new Set<string>();

    return {
      items: pageItems.map((t) => ({
        tripId: t.id.toString(),
        title: t.title,
        thumbnailUrl: t.coverMediaId != null ? (thumbById.get(t.coverMediaId.toString()) ?? null) : null,
        authorNickname: t.authorNickname,
        publishedAt: t.publishedAt,
        likeCount: t.likeCount,
        saveCount: t.saveCount,
        isSaved: savedIds.has(t.id.toString()),
        relevanceScore: t.relevanceScore,
      })),
      total,
      page,
      pageSize,
      hasNext: page * pageSize < total,
      signals: MAP_DIARY_SIGNALS,
      damping: MAP_DIARY_RANK_DAMPING,
    };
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
