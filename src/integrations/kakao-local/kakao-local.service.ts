import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { logStructured, maskSensitiveParams, summarizeErrorDetail } from '../../common/logging/log-format';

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
 * 모양(순수 fetch, 8초 타임아웃, 내부 에러 타입 변환, COM-SRV-005 로깅) — 이 프로젝트엔
 * passport/카카오 SDK 의존성이 없다.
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

    // COM-SRV-005: 인증은 헤더(Authorization: KakaoAK <key>)로만 전달되고 쿼리스트링엔
    // 안 섞이지만, 로그에는 그 헤더 자체를 아예 남기지 않는다(마스킹 유틸은 방어적으로 통일).
    const maskedParams = maskSensitiveParams({ categoryGroupCode, x, y, radius, size });
    const startedAtNs = process.hrtime.bigint();
    const logResult = (success: boolean, extra: Record<string, unknown>) => {
      const durationMs = Math.round((Number(process.hrtime.bigint() - startedAtNs) / 1e6) * 100) / 100;
      logStructured(this.logger, success ? 'log' : 'warn', 'external_api_call', {
        service: 'kakao-local',
        op: 'search/category',
        params: maskedParams,
        durationMs,
        success,
        ...extra,
      });
    };

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `KakaoAK ${this.key}` },
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) {
      logResult(false, { error: summarizeErrorDetail((e as Error).message) });
      throw new KakaoApiError(`요청 실패: ${(e as Error).message}`);
    }

    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      logResult(false, { httpStatus: res.status, error: summarizeErrorDetail(text) });
      throw new KakaoApiError('JSON 파싱 실패: ' + summarizeErrorDetail(text));
    }
    if (!res.ok) {
      const message = json?.message ?? summarizeErrorDetail(text);
      logResult(false, { httpStatus: res.status, error: message });
      throw new KakaoApiError(`API ${res.status}: ${message}`, String(res.status));
    }

    const items = json?.documents ?? [];
    logResult(true, { httpStatus: res.status, resultCount: items.length });
    return { totalCount: json?.meta?.total_count ?? 0, items };
  }
}
