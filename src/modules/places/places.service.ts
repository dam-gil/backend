import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { CacheService } from '../../common/cache/cache.service';
import { TourApiResult, TourApiService } from '../../integrations/tour-api/tour-api.service';
import { KakaoLocalService, KakaoSearchResult } from '../../integrations/kakao-local/kakao-local.service';
import { PlaceCacheService } from './place-cache.service';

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
}

/**
 * TourAPI 프록시 (캐시 경유). 프로토타입 server.js 의 nearby/search/detail/festival/course 이식.
 * 캐시 미스일 때만 실호출하며, 실호출 전 일일 쿼터를 소비/검사한다.
 */
@Injectable()
export class PlacesService {
  constructor(
    private readonly tour: TourApiService,
    private readonly kakao: KakaoLocalService,
    private readonly cache: CacheService,
    private readonly placeCache: PlaceCacheService,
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
    return this.cache.wrap(key, TTL.list, async () => {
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
  }

  /** 키워드 검색 */
  async search(q: string, type?: string, rows = '12'): Promise<TourApiResult> {
    if (!q) throw new HttpException({ code: 'VALIDATION', message: 'q 는 필수' }, HttpStatus.BAD_REQUEST);
    const key = `tour:search:${q}:${type ?? 'all'}:${rows}`;
    return this.cache.wrap(key, TTL.list, async () => {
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
  }

  /** 상세 (개요+운영정보+이미지 병합 + 연관 장소 + 코스 경유지) */
  async detail(contentId: string, contentTypeId = '12'): Promise<PlaceDetail> {
    if (!contentId) {
      throw new HttpException({ code: 'VALIDATION', message: 'contentId 는 필수' }, HttpStatus.BAD_REQUEST);
    }
    const key = `tour:detail:${contentId}:${contentTypeId}`;
    return this.cache.wrap(key, TTL.detail, async () => {
      const [common, intro, images, info] = await Promise.all([
        this.callGuarded('detailCommon2', { contentId }).catch(() => ({ totalCount: 0, items: [] }) as TourApiResult),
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
            img: r.firstimage || r.firstimage2 || '',
          }));
      }

      return {
        common: c,
        intro: intro.items[0] ?? null,
        images: images.items.map((i) => i.originimgurl).filter(Boolean),
        related,
        course: info.items
          .map((s) => ({
            num: +s.subnum,
            name: s.subname,
            overview: s.subdetailoverview,
            img: s.subdetailimg,
            contentId: s.subcontentid,
          }))
          .sort((a, b) => a.num - b.num),
      };
    });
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

  /** 축제 (기간 겹침) */
  async festivals(date?: string, areaCode?: string, rows = '12'): Promise<TourApiResult> {
    const start = date || new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const key = `tour:festival:${start}:${areaCode ?? 'all'}:${rows}`;
    return this.cache.wrap(key, TTL.festival, () =>
      this.callGuarded('searchFestival2', {
        numOfRows: rows,
        pageNo: '1',
        arrange: 'A',
        eventStartDate: start,
        areaCode,
      }),
    );
  }

  /** 지역기반 후보 수집 (추천용 — areaBasedList2). 유형별로 캐시. */
  async areaBased(areaCode: string, contentTypeId?: string, rows = '20'): Promise<TourApiResult> {
    if (!areaCode) {
      throw new HttpException({ code: 'VALIDATION', message: 'areaCode 는 필수' }, HttpStatus.BAD_REQUEST);
    }
    const key = `tour:area:${areaCode}:${contentTypeId ?? 'all'}:${rows}`;
    return this.cache.wrap(key, TTL.list, async () => {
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
