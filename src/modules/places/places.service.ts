import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma, RegionSource } from '@prisma/client';
import { CacheService } from '../../common/cache/cache.service';
import { TourApiResult, TourApiService } from '../../integrations/tour-api/tour-api.service';
import { KakaoLocalService, KakaoSearchResult } from '../../integrations/kakao-local/kakao-local.service';
import { RegionsService } from '../regions/regions.service';
import { PlaceCacheService } from './place-cache.service';
import { pickTourImage, toHttpsTourImage, toHttpsTourImages } from '../../common/media/tour-image-url';
import { PrismaService } from '../../prisma/prisma.service';
import { evaluatePlaceCoordinate } from './place-coordinate-quality';
import { UpsertKakaoPlaceDto } from './dto/kakao-place.dto';

// 캐시 TTL(초) — docs/04_BACKEND_DESIGN §6.1
const TTL = {
  list: 5 * 60, // 좌표/키워드 목록
  festival: 6 * 60 * 60,
  course: 7 * 24 * 60 * 60,
  detail: 7 * 24 * 60 * 60,
  meta: 30 * 24 * 60 * 60,
  kakao: 24 * 60 * 60, // 카카오 Local 카테고리 검색(결정 S-3) — 상호 존재는 자주 안 바뀌어 TourAPI list(5분)보다 길게
};

// 카카오 Local 일일 쿼터(무료 티어 기본 100,000/day) — TourAPI(900/900)보다 훨씬 넉넉해 별도 카운터로 분리
const KAKAO_DAILY_QUOTA = 90000;

export type FestivalStatus = 'ongoing' | 'upcoming' | 'ended' | 'unknown';

/**
 * 오늘 날짜를 KST(UTC+9) 기준 YYYYMMDD 로. 국내 축제 일정과 비교하는 값이라 서버 타임존(운영 EC2 는
 * UTC)이 아니라 KST 로 판정해야 한다 — UTC 기준이면 매일 09:00 KST 이전(=전날 UTC) 구간에서 하루
 * 어긋나 "오늘 끝나는 축제"가 ended 로 보인다.
 * (참고: 기존 festivals() 의 기본 eventStartDate 는 예전부터 UTC 기준이었고, 이번엔 무회귀 원칙상
 *  그대로 뒀다 — 그쪽은 TourAPI 필터 파라미터라 하루 차이가 결과에 거의 영향을 안 준다.)
 */
export function kstTodayYmd(): string {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10).replace(/-/g, '');
}

/** YYYYMMDD 문자열 비교(사전순=날짜순이라 파싱 불필요). 날짜가 없으면 unknown. (export 는 경계값 검증용) */
export function festivalStatus(startYmd: string | undefined, endYmd: string | undefined, todayYmd: string): FestivalStatus {
  if (!startYmd || !endYmd) return 'unknown';
  if (todayYmd < startYmd) return 'upcoming';
  if (todayYmd > endYmd) return 'ended';
  return 'ongoing';
}

function festivalDateToYmd(value: Date | null): string | undefined {
  if (!value) return undefined;
  return value.toISOString().slice(0, 10).replace(/-/g, '');
}

function parseFestivalYmd(value: string): Date | null {
  if (!/^\d{8}$/.test(value)) {
    return null;
  }

  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));

  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return date;
}

export interface PlaceDetail {
  common: Record<string, any> | null;
  intro: Record<string, any> | null;
  images: string[];
  related: {
    contentId: string;
    contentTypeId: string;
    title: string;
    addr1: string;
    dist: string;
    img: string;
  }[];
  course: { num: number; name: string; overview: string; img: string; contentId: string }[];
  degraded?: boolean; // AI-SRV-012 — place_cache 폴백으로 대체된 결과면 true
}

/**
 * TourAPI 프록시 (캐시 경유). 프로토타입 server.js 의 nearby/search/detail/festival/course 이식.
 * 캐시 미스일 때만 실호출하며, 실호출 전 일일 쿼터를 소비/검사한다.
 * AI-SRV-012: 외부 호출이 재시도까지 실패하면 nearby/search/areaBased/detail 은 place_cache 로
 * 폴백해 "가능한 범위"의 결과를 서빙(degraded:true 로 표시) — 카카오는 폴백 대상 아님(부분격리로
 * "카페 없이 완성"이 정책, 캐시로 대체 서빙하지 않음).
 */
@Injectable()
export class PlacesService {
  private readonly logger = new Logger(PlacesService.name);

  constructor(
    private readonly tour: TourApiService,
    private readonly kakao: KakaoLocalService,
    private readonly cache: CacheService,
    private readonly placeCache: PlaceCacheService,
    private readonly regions: RegionsService,
    private readonly prisma: PrismaService,
  ) {}

  /** 실호출 래퍼: 쿼터 소비 → 초과 시 503 */
  private async callGuarded(op: string, params: Record<string, string | number | undefined>) {
    const quota = await this.cache.consumeQuota();
    if (!quota.allowed) {
      throw new HttpException(
        { code: 'QUOTA_EXCEEDED', message: `일일 TourAPI 한도 초과(${quota.count})` },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.tour.call(op, params);
  }

  /**
   * MAP — 내 주변 키워드 장소 검색(카카오 Local `keyword.json`).
   *
   * 사진 태깅용이다. TourAPI searchKeyword2 는 관광 데이터셋이라 일반 상호 리콜이 거의 없어
   * (2026-09-15 실측: "스타벅스" 2건, "속초 카페" 0건) 카페·식당을 고를 수가 없었다.
   * 카카오는 롱테일을 덮고 거리순 정렬·distance 값을 네이티브로 준다.
   *
   * 좌표가 오면 거리순(sort=distance), 없으면 정확도순으로 폴백한다 — 후자는 distance 가 null.
   * 응답에는 정규화 필드와 함께 `kakaoPlace`(카카오 원본 그대로)를 실어 보낸다. 프론트가 그걸
   * 손대지 않고 POST /places/from-kakao 에 넘기면 place_cache 승격 → contentId → PATCH location
   * 으로 이어진다(필드명을 중간에서 바꾸면 매핑 실수가 난다).
   *
   * ⚠️ 기존 /places/search(TourAPI 관광 검색)는 건드리지 않는다 — 용도가 다르다.
   */
  async nearbySearch(q: string, opts: { lat?: string; lng?: string; radius?: number; size?: number }) {
    const query = (q ?? '').trim();
    if (!query) {
      throw new HttpException({ code: 'VALIDATION', message: 'q 는 필수' }, HttpStatus.BAD_REQUEST);
    }

    // 카카오 x=경도, y=위도 — 우리 파라미터(lat/lng)와 순서가 반대다. 여기서 한 번만 뒤집는다.
    const x = opts.lng?.trim() || undefined;
    const y = opts.lat?.trim() || undefined;
    const hasCoords = !!x && !!y;

    const quota = await this.cache.consumeQuota(KAKAO_DAILY_QUOTA, 'kakao');
    if (!quota.allowed) {
      throw new HttpException(
        { code: 'KAKAO_QUOTA_EXCEEDED', message: `일일 카카오 Local 한도 초과(${quota.count})` },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    const result = await this.kakao.searchByKeyword(query, { x, y, radius: opts.radius, size: opts.size });

    const items = (result.items ?? []).map((doc: Record<string, any>) => ({
      kakaoId: String(doc.id ?? ''),
      placeName: doc.place_name ?? null,
      // 카카오 x=경도/y=위도 → 우리 계약(lat/lng)으로 정규화.
      lat: doc.y != null && String(doc.y).trim() ? Number(doc.y) : null,
      lng: doc.x != null && String(doc.x).trim() ? Number(doc.x) : null,
      addressName: doc.address_name ?? null,
      roadAddressName: doc.road_address_name ?? null,
      categoryGroupCode: doc.category_group_code || null,
      categoryName: doc.category_name ?? null,
      // 카카오가 계산해 준 중심좌표까지 거리(미터). 좌표를 안 줬으면 카카오도 안 준다.
      distanceMeters: doc.distance != null && String(doc.distance).trim() ? Number(doc.distance) : null,
      // POST /places/from-kakao 가 그대로 받는 원본 — 프론트는 이 객체를 건드리지 말고 통과시킬 것.
      kakaoPlace: {
        id: String(doc.id ?? ''),
        place_name: doc.place_name ?? undefined,
        x: doc.x != null ? String(doc.x) : undefined,
        y: doc.y != null ? String(doc.y) : undefined,
        road_address_name: doc.road_address_name || undefined,
        address_name: doc.address_name || undefined,
        category_group_code: doc.category_group_code || undefined,
      },
    }));

    // 카카오 조회는 항상 정확도순이다(size 15 를 근처 무관 상호가 채우는 걸 막으려고 sort 를 안 보낸다
    // — kakao-local.service 주석 참고). 좌표를 받았으면 **여기서 거리순으로 다시 세운다**:
    // 조회는 관련성, 랭킹은 거리. 거리 미상은 뒤로 보내되 정확도 순서를 유지한다.
    if (hasCoords) {
      items.sort((a, b) => {
        if (a.distanceMeters == null && b.distanceMeters == null) return 0;
        if (a.distanceMeters == null) return 1;
        if (b.distanceMeters == null) return -1;
        return a.distanceMeters - b.distanceMeters;
      });
    }

    return {
      query,
      sort: hasCoords ? 'distance' : 'accuracy',
      totalCount: result.totalCount,
      items,
    };
  }

  /** 카카오 Local 실호출 래퍼: 쿼터 소비(별도 카운터) → 초과 시 503 */
  private async callKakaoGuarded(categoryGroupCode: string, x: string, y: string, radius: number, size: number) {
    const quota = await this.cache.consumeQuota(KAKAO_DAILY_QUOTA, 'kakao');
    if (!quota.allowed) {
      throw new HttpException(
        { code: 'KAKAO_QUOTA_EXCEEDED', message: `일일 카카오 Local 한도 초과(${quota.count})` },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.kakao.searchByCategory(categoryGroupCode, x, y, radius, size);
  }

  /** 카카오 Local 카테고리 검색(캐시 경유) — 카페(CE7)/음식점(FD6) 후보 수집용(결정 S-2/S-3). x=lng, y=lat. */
  async kakaoNearby(categoryGroupCode: string, x: string, y: string, radius: number, size = 15): Promise<KakaoSearchResult> {
    const key = `kakao:cat:${categoryGroupCode}:${x}:${y}:${radius}:${size}`;
    return this.cache.wrap(key, TTL.kakao, async () => {
      const result = await this.callKakaoGuarded(categoryGroupCode, x, y, radius, size);
      await this.placeCache.upsertKakaoItems(result.items, categoryGroupCode); // COM-DATA-004 write-through(캐시 미스일 때만)
      return result;
    });
  }

  /** 좌표 기반 주변 관광지 (mapX=경도/lng, mapY=위도/lat) */
  async nearby(lat: string, lng: string, radius = '3000', type?: string, rows = '12'): Promise<TourApiResult> {
    if (!lat || !lng) {
      throw new HttpException({ code: 'VALIDATION', message: 'lat, lng 는 필수' }, HttpStatus.BAD_REQUEST);
    }
    const key = `tour:nearby:${lng}:${lat}:${radius}:${type ?? 'all'}:${rows}`;
    try {
      return await this.cache.wrap(key, TTL.list, async () => {
        const result = await this.callGuarded('locationBasedList2', {
          numOfRows: rows,
          pageNo: '1',
          arrange: 'E', // 거리순
          mapX: lng,
          mapY: lat,
          radius,
          contentTypeId: type,
        });
        await this.placeCache.upsertTourItems(result.items); // COM-DATA-004 write-through — 여행기록(B4)이 타는 경로
        return result;
      });
    } catch (e) {
      this.logger.warn(`nearby() 실패 → place_cache 폴백: ${(e as Error).message}`);
      const cached = await this.placeCache.findNearby(Number(lat), Number(lng), Number(radius), Number(rows), type);
      const items = await Promise.all(cached.map((c) => this.placeCache.toRawTourItem(c)));
      return { totalCount: items.length, items, degraded: true };
    }
  }

  /** 키워드 검색 */
  /**
   * 카카오에서 고른 장소를 place_cache 에 승격하고 contentId 를 돌려준다.
   *
   * 왜 필요한가: 사진에 위치를 태깅할 때 카카오 raw place id 를 그대로 placeContentId 에 넣으면
   * place_cache miss 라 일자별 코스의 장소명이 비고(핀만 뜸) 지도 상세·관련 다이어리도 끊긴다.
   * 이 엔드포인트를 한 번 거치면 캐시에 행이 생겨서 이름·좌표·상세·관련 다이어리가 전부 붙는다.
   *
   * upsert 로직은 기존 upsertKakaoItems() 를 그대로 호출한다(재구현하지 않음) — contentId 가
   * `kakao_{id}` 로 결정적이라 같은 장소를 몇 번 보내도 같은 행이 갱신될 뿐 중복이 안 생긴다.
   * 그 함수는 실패를 삼키고 void 를 반환하므로, upsert 뒤 되읽어 성공 여부를 판정한다.
   */
  async upsertFromKakao(dto: UpsertKakaoPlaceDto) {
    const id = String(dto.id ?? '').trim();
    if (!id) {
      throw new HttpException({ code: 'VALIDATION', message: 'id 는 필수' }, HttpStatus.BAD_REQUEST);
    }

    // 좌표는 있으면 한국 범위인지 확인한다(축제 시드의 isSearchable 판정과 같은 함수) — 0,0 이나
    // x/y 를 뒤집어 보낸 값이 그대로 캐시에 박히면 지도에 엉뚱한 핀이 생긴다.
    const lat = dto.y != null && String(dto.y).trim() ? Number(dto.y) : null;
    const lng = dto.x != null && String(dto.x).trim() ? Number(dto.x) : null;
    if (lat != null || lng != null) {
      const quality = evaluatePlaceCoordinate(lat, lng);
      if (!quality.isSearchable) {
        throw new HttpException(
          { code: 'VALIDATION', message: '좌표가 유효한 한국 범위가 아닙니다(x=경도, y=위도 확인)', detail: { lat, lng, status: quality.status } },
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    await this.placeCache.upsertKakaoItems([{ ...dto, id }], dto.category_group_code ?? '');

    const row = await this.placeCache.findByContentId(`kakao_${id}`);
    if (!row) {
      throw new HttpException(
        { code: 'PLACE_UPSERT_FAILED', message: '장소를 캐시에 저장하지 못했습니다' },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    return {
      contentId: row.contentId,
      title: row.title,
      addr1: row.addr1,
      lat: row.lat,
      lng: row.lng,
      placeType: row.placeType,
      regionId: row.regionId,
      source: row.source,
    };
  }

  async search(q: string, type?: string, rows = '12'): Promise<TourApiResult> {
    if (!q) throw new HttpException({ code: 'VALIDATION', message: 'q 는 필수' }, HttpStatus.BAD_REQUEST);
    const key = `tour:search:${q}:${type ?? 'all'}:${rows}`;
    try {
      return await this.cache.wrap(key, TTL.list, async () => {
        const result = await this.callGuarded('searchKeyword2', {
          numOfRows: rows,
          pageNo: '1',
          arrange: 'A',
          keyword: q,
          contentTypeId: type,
        });
        await this.placeCache.upsertTourItems(result.items); // COM-DATA-004 write-through — mustInclude/liked 등 AI 경로가 타는 경로
        return result;
      });
    } catch (e) {
      this.logger.warn(`search() 실패 → place_cache 폴백: ${(e as Error).message}`);
      const cached = await this.placeCache.searchByTitle(q, Number(rows));
      const items = await Promise.all(cached.map((c) => this.placeCache.toRawTourItem(c)));
      return { totalCount: items.length, items, degraded: true }; // 캐시도 0건이면 에러 아니고 빈 결과(검색은 원래도 0건일 수 있음)
    }
  }

  /** 상세 (개요+운영정보+이미지 병합 + 연관 장소 + 코스 경유지) */
  async detail(contentId: string, contentTypeId = '12'): Promise<PlaceDetail> {
    if (!contentId) {
      throw new HttpException({ code: 'VALIDATION', message: 'contentId 는 필수' }, HttpStatus.BAD_REQUEST);
    }
    // 카카오 장소(kakao_ 접두)는 TourAPI 에 존재하지 않는다. 그런데 detailCommon2 는 모르는 id 에
    // **에러가 아니라 "0건 성공"** 을 돌려줘서, 아래 catch 의 place_cache 폴백이 영영 안 걸렸다
    // → common:null 인 빈 상세가 나가고(그게 7일 캐시까지 됐다) 좌표·장소명이 끊겼다.
    // 그래서 여기서 먼저 갈라 캐시로 직접 만든다 — 덤으로 TourAPI 3콜(일 900 한도)도 안 쓴다.
    if (contentId.startsWith('kakao_')) return this.detailFromCache(contentId);

    const key = `tour:detail:${contentId}:${contentTypeId}`;
    try {
      return await this.cache.wrap(key, TTL.detail, async () => {
        // detailCommon2 는 일부러 안 캐치 — 이게 실패해야 (지금까진 셋 다 개별 캐치라 절대 안
        // 던져지고 "성공(빈 값)"으로 위장돼서) 폴백이 트리거됨. 나머지 셋(부가 정보)은 기존대로
        // 개별 degrade 유지 — 상세 화면이 intro/이미지 하나 없다고 전체가 죽을 필요는 없음.
        const [common, intro, images, info] = await Promise.all([
          this.callGuarded('detailCommon2', { contentId }),
          this.callGuarded('detailIntro2', { contentId, contentTypeId }).catch(() => ({ totalCount: 0, items: [] }) as TourApiResult),
          this.callGuarded('detailImage2', { contentId, imageYN: 'Y' }).catch(() => ({ totalCount: 0, items: [] }) as TourApiResult),
          contentTypeId === '25'
            ? this.callGuarded('detailInfo2', { contentId, contentTypeId }).catch(() => ({ totalCount: 0, items: [] }) as TourApiResult)
            : Promise.resolve({ totalCount: 0, items: [] } as TourApiResult),
        ]);

        const c = common.items[0] ?? null;
        if (c) await this.placeCache.upsertTourItems([c]); // COM-DATA-004 write-through(캐시 미스일 때만)

        // 연관 장소: 같은 좌표 주변 + 같은 타입에서 자기 자신 제외 4곳 (유료 연관데이터셋 대체)
        let related: PlaceDetail['related'] = [];
        if (c && c.mapx && c.mapy && contentTypeId !== '25') {
          const near = await this.callGuarded('locationBasedList2', {
            numOfRows: '10',
            pageNo: '1',
            arrange: 'E',
            mapX: c.mapx,
            mapY: c.mapy,
            radius: '10000',
            contentTypeId,
          }).catch(() => ({ totalCount: 0, items: [] }) as TourApiResult);
          related = near.items
            .filter((r) => r.contentid !== contentId)
            .slice(0, 4)
            .map((r) => ({
              contentId: r.contentid,
              contentTypeId: r.contenttypeid,
              title: r.title,
              addr1: r.addr1,
              dist: r.dist,
              // locationBasedList2 는 실측상 이미지를 전수 http 로 준다 — 승격 안 하면
              // 앱(https)에서 mixed content 로 전부 차단돼 "근처 축제"가 한 장도 안 보인다.
              img: pickTourImage(r) ?? '',
            }));
        }

        return {
          // detailCommon2 의 대표 이미지도 http 로 오는 콘텐츠가 있다(실측 혼재) — 원본 item 을
          // 그대로 내보내는 계약은 유지하면서 이미지 두 필드만 https 로 승격한다.
          common: c && {
            ...c,
            firstimage: toHttpsTourImage(c.firstimage),
            firstimage2: toHttpsTourImage(c.firstimage2),
          },
          intro: intro.items[0] ?? null,
          images: toHttpsTourImages(images.items.map((i) => i.originimgurl)),
          related,
          course: info.items
            .map((s) => ({
              num: +s.subnum,
              name: s.subname,
              overview: s.subdetailoverview,
              img: toHttpsTourImage(s.subdetailimg) ?? '',
              contentId: s.subcontentid,
            }))
            .sort((a, b) => a.num - b.num),
        };
      });
    } catch (e) {
      this.logger.warn(`detail(${contentId}) 실패 → place_cache 폴백: ${(e as Error).message}`);
      return this.detailFromCache(contentId);
    }
  }

  /**
   * place_cache 만으로 상세를 구성한다 — TourAPI 장애 폴백과 카카오 장소가 **같은 규약**을 쓰게 하나로 묶었다.
   *
   * 채우는 건 common(장소명·주소·좌표)뿐이다. intro(운영정보)·images·related·course 는 TourAPI 전용
   * 데이터셋이라 캐시에 없다 — 빈 값으로 두고 `degraded: true` 로 "내용이 얕다"를 명시한다
   * (호출부가 "정상인데 비어있음"과 구분할 수 있어야 한다. 예전 카카오 경로는 이 플래그조차 없었다).
   *
   * ⚠️ 응답을 캐시하지 않는다. place_cache 는 이미 DB 라 재조회가 싸고, 무엇보다 빈/얕은 응답을
   * 7일(TTL.detail) 씩 굳히면 이번 같은 버그가 고쳐진 뒤에도 한참 남는다.
   */
  private async detailFromCache(contentId: string): Promise<PlaceDetail> {
    const cached = await this.placeCache.findByContentId(contentId);
    if (!cached) {
      throw new HttpException(
        { code: 'PLACE_UNAVAILABLE', message: '외부 API 장애로 상세 정보를 가져올 수 없고 캐시에도 없음' },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const common = await this.placeCache.toRawTourItem(cached);
    return {
      common,
      intro: null,
      // TourAPI 장애 폴백도 같은 상세 계약을 쓴다 — place_cache 에 http 로 굳은 값이 있을 수
      // 있어 여기서도 승격한다(캐시 적재 시점 규칙이 달랐던 과거 행 대비).
      images: toHttpsTourImages([cached.firstImage]),
      related: [],
      course: [],
      degraded: true,
    };
  }

  /** 상세 intro 단건 (추천 Group B 보정용 — detail 전체보다 가벼움, 1콜) */
  async intro(contentId: string, contentTypeId = '12'): Promise<Record<string, any> | null> {
    const key = `tour:intro:${contentId}:${contentTypeId}`;
    const res = await this.cache.wrap(key, TTL.detail, () =>
      this.callGuarded('detailIntro2', { contentId, contentTypeId }).catch(
        () => ({ totalCount: 0, items: [] }) as TourApiResult,
      ),
    );
    return res.items[0] ?? null;
  }

  /**
   * 축제 (기간 겹침). 페이지네이션(page/pageSize)과 item 별 진행상태(status)를 추가하되, 기존
   * 응답 필드(totalCount/items)와 기존 파라미터(date/areaCode/rows)는 그대로 둔다(비파괴).
   *
   * status 는 TourAPI 가 안 주는 계산값이다 — intro 의 progresstype/festivaltype 은 실측상 자주
   * 비어있어(표본 3건 중 2건 null/빈문자열) 신뢰할 수 없어서, eventstartdate/eventenddate 와
   * 오늘(KST)을 직접 비교해서 만든다.
   *
   * ⚠️ 서버사이드 status "필터"는 일부러 안 만든다 — TourAPI 는 status 개념이 없어 상류로 못 밀고,
   * 페이지 안에서 걸러내면 totalCount 와 실제 개수가 어긋난다(필터 전 총계라). 대신 모든 item 에
   * status 를 붙여 내려주고 필터링은 프론트가 한다(합의된 계약).
   */
  async festivals(date?: string, areaCode?: string, rows = '12', page = 1, pageSize?: number): Promise<TourApiResult> {
    const start = date || new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const numOfRows = String(pageSize ?? Number(rows));
    const pageNo = String(page);
    const key = `tour:festival:${start}:${areaCode ?? 'all'}:${numOfRows}:${pageNo}`;
    const result = await this.cache.wrap(key, TTL.festival, () =>
      this.callGuarded('searchFestival2', {
        numOfRows,
        pageNo,
        arrange: 'A',
        eventStartDate: start,
        areaCode,
      }),
    );

    const today = kstTodayYmd();
    const items = result.items.map((item) => ({
      ...item,
      status: festivalStatus(item.eventstartdate as string | undefined, item.eventenddate as string | undefined, today),
    }));

    const total = result.totalCount;
    return {
      ...result,
      items,
      total,
      hasNext: Number(pageNo) * Number(numOfRows) < total,
    } as TourApiResult;
  }

  /**
   * Festival canonical DB list.
   * Existing festivals() stays TourAPI-backed until nationwide preload is complete.
   */
  async festivalsFromDb(
    date?: string,
    areaCode?: string,
    rows = '12',
    page = 1,
    pageSize?: number,
  ): Promise<TourApiResult> {
    const startYmd = date || kstTodayYmd();

    const startDate = parseFestivalYmd(startYmd);

    if (!startDate) {
      throw new HttpException(
        { code: 'VALIDATION', message: 'date must be valid YYYYMMDD.' },
        HttpStatus.BAD_REQUEST,
      );
    }

    const parsedPageSize = pageSize ?? Number(rows);
    const take =
      Number.isFinite(parsedPageSize) && parsedPageSize > 0
        ? Math.min(Math.floor(parsedPageSize), 100)
        : 12;

    const currentPage =
      Number.isFinite(page) && page > 0
        ? Math.floor(page)
        : 1;

    const where: Prisma.FestivalWhereInput = {
      isSearchable: true,
      eventEndDate: { gte: startDate },
    };

    if (areaCode) {
      where.region = {
        is: {
          mappings: {
            some: {
              source: RegionSource.tour,
              OR: [
                { externalCode: areaCode },
                { externalCode: { startsWith: `${areaCode}_` } },
              ],
            },
          },
        },
      };
    }

    const [totalCount, festivals] = await this.prisma.$transaction([
      this.prisma.festival.count({ where }),
      this.prisma.festival.findMany({
        where,
        orderBy: [
          { eventStartDate: 'asc' },
          { name: 'asc' },
        ],
        skip: (currentPage - 1) * take,
        take,
        include: {
          region: {
            include: {
              mappings: {
                where: { source: RegionSource.tour },
              },
            },
          },
        },
      }),
    ]);

    const today = kstTodayYmd();

    const items = festivals.map((festival) => {
      const start = festivalDateToYmd(festival.eventStartDate);
      const end = festivalDateToYmd(festival.eventEndDate);

      const tourMapping =
        festival.region?.mappings.find((mapping) =>
          mapping.externalCode.includes('_'),
        ) ?? festival.region?.mappings[0];

      const [mappedAreaCode, mappedSigunguCode] =
        tourMapping?.externalCode.split('_') ?? [];

      return {
        contentid: festival.externalId,
        contenttypeid: '15',
        title: festival.name,
        addr1: festival.address ?? '',
        mapx: festival.lng === null ? '' : String(festival.lng),
        mapy: festival.lat === null ? '' : String(festival.lat),
        eventstartdate: start ?? '',
        eventenddate: end ?? '',
        cat1: festival.cat1 ?? '',
        cat2: festival.cat2 ?? '',
        cat3: festival.cat3 ?? '',
        areacode: mappedAreaCode ?? areaCode ?? '',
        sigungucode: mappedSigunguCode ?? '',
        status: festivalStatus(start, end, today),
      };
    });

    return {
      totalCount,
      items,
      total: totalCount,
      hasNext: currentPage * take < totalCount,
    } as TourApiResult;
  }

  /** 지역기반 후보 수집 (추천용 — areaBasedList2). 유형별로 캐시. */
  async areaBased(areaCode: string, contentTypeId?: string, rows = '20'): Promise<TourApiResult> {
    if (!areaCode) {
      throw new HttpException({ code: 'VALIDATION', message: 'areaCode 는 필수' }, HttpStatus.BAD_REQUEST);
    }
    const key = `tour:area:${areaCode}:${contentTypeId ?? 'all'}:${rows}`;
    try {
      return await this.cache.wrap(key, TTL.list, async () => {
        const result = await this.callGuarded('areaBasedList2', {
          numOfRows: rows,
          pageNo: '1',
          arrange: 'P', // 인기(대표이미지 우선) 정렬
          areaCode,
          contentTypeId,
        });
        await this.placeCache.upsertTourItems(result.items); // COM-DATA-004 write-through — AI 코스생성(B9)이 타는 경로
        return result;
      });
    } catch (e) {
      this.logger.warn(`areaBased(${areaCode}) 실패 → place_cache 폴백: ${(e as Error).message}`);
      const region = await this.regions.resolveRegion({ type: 'tourapi', areaCode: Number(areaCode) });
      if (!region) return { totalCount: 0, items: [], degraded: true };
      const cached = await this.placeCache.listByRegion(region.id, contentTypeId, Number(rows));
      const items = await Promise.all(cached.map((c) => this.placeCache.toRawTourItem(c)));
      return { totalCount: items.length, items, degraded: true };
    }
  }

  /** 여행코스 (contentTypeId=25) */
  async courses(areaCode = '32', rows = '9'): Promise<TourApiResult> {
    const key = `tour:course:${areaCode}:${rows}`;
    return this.cache.wrap(key, TTL.course, () =>
      this.callGuarded('areaBasedList2', {
        numOfRows: rows,
        pageNo: '1',
        arrange: 'A',
        areaCode,
        contentTypeId: '25',
      }),
    );
  }

  /** 메타: 시도 지역코드 */
  async areas(): Promise<TourApiResult> {
    return this.cache.wrap('tour:meta:areas', TTL.meta, () =>
      this.callGuarded('areaCode2', { numOfRows: '30', pageNo: '1' }),
    );
  }

  /** 메타: 대분류 카테고리 */
  async categories(): Promise<TourApiResult> {
    return this.cache.wrap('tour:meta:categories', TTL.meta, () =>
      this.callGuarded('categoryCode2', { numOfRows: '50', pageNo: '1' }),
    );
  }
}
