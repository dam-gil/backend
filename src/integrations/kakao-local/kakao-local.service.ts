import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const BASE = 'https://dapi.kakao.com/v2/local';

/** 외부 카카오 Local API 오류 (클라이언트로 원문이 새지 않게 내부 예외로 변환) */
export class KakaoApiError extends Error {
  constructor(
    message: string,
    readonly code: string = 'KAKAO_UPSTREAM',
  ) {
    super(message);
    this.name = 'KakaoApiError';
  }
}

export interface KakaoPlace {
  id: string;
  place_name: string;
  category_group_code: string;
  category_name: string;
  address_name: string;
  road_address_name: string;
  x: string; // lng
  y: string; // lat
  distance: string;
}

export interface KakaoSearchResult {
  totalCount: number;
  items: KakaoPlace[];
}

/**
 * 카카오 Local 저수준 클라이언트(카테고리 검색). TourApiService(tour-api.service.ts)와 동일한
 * 모양(순수 fetch, 8초 타임아웃, 내부 에러 타입 변환) — 이 프로젝트엔 passport/카카오 SDK 의존성이 없다.
 */
@Injectable()
export class KakaoLocalService {
  private readonly logger = new Logger(KakaoLocalService.name);
  private readonly key: string;

  constructor(config: ConfigService) {
    this.key = config.get<string>('KAKAO_REST_KEY') ?? '';
    if (!this.key) this.logger.warn('KAKAO_REST_KEY 미설정 — 카카오 Local 호출이 실패한다');
  }

  /** 카테고리 기반 좌표 주변 검색(카페=CE7, 음식점=FD6). x=lng, y=lat, radius 미터(최대 20000, 카카오 제약). */
  async searchByCategory(categoryGroupCode: string, x: string, y: string, radius: number, size = 15): Promise<KakaoSearchResult> {
    if (!this.key) throw new KakaoApiError('KAKAO_REST_KEY 미설정', 'CONFIG');

    const qs = new URLSearchParams({
      category_group_code: categoryGroupCode,
      x,
      y,
      radius: String(Math.min(radius, 20000)),
      size: String(Math.min(size, 15)),
      sort: 'distance',
    });
    const url = `${BASE}/search/category.json?${qs.toString()}`;

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `KakaoAK ${this.key}` },
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) {
      throw new KakaoApiError(`요청 실패: ${(e as Error).message}`);
    }

    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw new KakaoApiError('JSON 파싱 실패: ' + text.slice(0, 160));
    }
    if (!res.ok) {
      throw new KakaoApiError(`API ${res.status}: ${json?.message ?? text.slice(0, 160)}`, String(res.status));
    }

    return { totalCount: json?.meta?.total_count ?? 0, items: json?.documents ?? [] };
  }
}
