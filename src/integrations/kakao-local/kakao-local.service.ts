import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { logStructured, maskSensitiveParams, summarizeErrorDetail } from '../../common/logging/log-format';
import { RetryableError, withRetry } from '../../common/resilience/retry';
import { ExternalApiStatsService } from '../../common/external-stats/external-api-stats.service';

const BASE = 'https://dapi.kakao.com/v2/local';
const TIMEOUT_MS = 5000; // AI-SRV-012 — 8s→5s(재시도 예산 확보)

/** 외부 카카오 Local API 오류 (클라이언트로 원문이 새지 않게 내부 예외로 변환) */
export class KakaoApiError extends Error implements RetryableError {
  constructor(
    message: string,
    readonly code: string = 'KAKAO_UPSTREAM',
    readonly retryable: boolean = false, // AI-SRV-012 — 네트워크/타임아웃/5xx 만 true, 4xx·설정오류는 false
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

export interface KakaoRegionDocument {
  region_type: 'H' | 'B';
  code: string;
  address_name: string;
  region_1depth_name: string;
  region_2depth_name: string;
  region_3depth_name: string;
  region_4depth_name: string;
}

export interface KakaoRegionResult {
  documents: KakaoRegionDocument[];
  legalRegion: KakaoRegionDocument | null;
}

export interface KakaoSearchResult {
  totalCount: number;
  items: KakaoPlace[];
  degraded?: boolean; // AI-SRV-012 — 필요 시 확장 여지(현재 카카오는 캐시 폴백 대상 아님, 격리로만 처리)
}

/**
 * 카카오 Local 저수준 클라이언트(카테고리 검색). TourApiService(tour-api.service.ts)와 동일한
 * 모양(순수 fetch, 5초 타임아웃+재시도, 내부 에러 타입 변환, COM-SRV-005 로깅) — 이 프로젝트엔
 * passport/카카오 SDK 의존성이 없다.
 */
@Injectable()
export class KakaoLocalService {
  private readonly logger = new Logger(KakaoLocalService.name);
  private readonly key: string;

  constructor(
    config: ConfigService,
    private readonly stats: ExternalApiStatsService,
  ) {
    this.key = config.get<string>('KAKAO_REST_KEY') ?? '';
    if (!this.key) this.logger.warn('KAKAO_REST_KEY 미설정 — 카카오 Local 호출이 실패한다');
  }

  /** 카테고리 기반 좌표 주변 검색(카페=CE7, 음식점=FD6). x=lng, y=lat, radius 미터(최대 20000, 카카오 제약). */
  async searchByCategory(categoryGroupCode: string, x: string, y: string, radius: number, size = 15): Promise<KakaoSearchResult> {
    return withRetry((attempt) => this.searchByCategoryOnce(categoryGroupCode, x, y, radius, size, attempt));
  }

  /**
   * 키워드 장소 검색(`/search/keyword.json`) — 사진 태깅용 "내 주변 키워드 검색".
   *
   * TourAPI searchKeyword2 는 관광 데이터셋이라 일반 상호 리콜이 거의 없다(2026-09-15 실측:
   * "스타벅스" 2건, "속초 카페" 0건). 반면 카카오는 카페·식당 롱테일을 덮고 **거리순 정렬과
   * 중심좌표까지의 distance 값을 네이티브로** 준다.
   *
   * ⚠️ **조회는 항상 정확도순(accuracy)이다** — sort 를 안 보낸다. 거리순 정렬은 호출부가
   *    응답의 distance 로 직접 한다(조회/랭킹 분리. 이유는 searchByKeywordOnce 주석 참고).
   * ⚠️ distance(중심좌표까지 미터)는 x·y 를 주면 따라온다. 좌표를 안 주면 아예 안 온다.
   * ⚠️ x=경도, y=위도 다(위/경도 순서가 바뀌면 엉뚱한 지역이 나온다).
   * ⚠️ radius 는 **선택**이다 — 안 주면 거리 상한 없이 전국에서 찾는다.
   *    키워드 검색은 "이름을 아는 곳"을 찾는 용도라 기본 상한을 두면 먼 목적지가 통째로 사라진다.
   *    반경을 좁히고 싶은 호출자만 명시할 것(카테고리 기반 '내 주변'은 searchByCategory 쪽이다).
   */
  async searchByKeyword(
    query: string,
    opts: { x?: string; y?: string; radius?: number; size?: number } = {},
  ): Promise<KakaoSearchResult> {
    return withRetry((attempt) => this.searchByKeywordOnce(query, opts, attempt));
  }

  async coord2RegionCode(x: string, y: string): Promise<KakaoRegionResult> {
    return withRetry((attempt) => this.coord2RegionCodeOnce(x, y, attempt));
  }

  private async searchByKeywordOnce(
    query: string,
    opts: { x?: string; y?: string; radius?: number; size?: number },
    attempt: number,
  ): Promise<KakaoSearchResult> {
    if (!this.key) throw new KakaoApiError('KAKAO_REST_KEY 미설정', 'CONFIG', false);

    const hasCoords = !!opts.x && !!opts.y;
    const qs = new URLSearchParams({
      query,
      size: String(Math.min(opts.size ?? 15, 15)), // 카카오 상한 15
    });
    if (hasCoords) {
      qs.set('x', opts.x!);
      qs.set('y', opts.y!);
      // ⚠️ radius 는 **호출자가 준 경우에만** 보낸다. 예전엔 미지정 시 20000(카카오 상한)을 넣었는데,
      // 그게 "이름으로 찾는 검색"에 거리 상한을 걸어버렸다 — 안산에서 '경포해수욕장'(약 191km)을
      // 정확히 쳐도 0건이었다(실측: radius 생략 3건 / radius=20000 0건).
      // 파라미터를 빼면 카카오는 전국에서 찾는다.
      // 클램프는 유지 — 20000 초과는 카카오가 400(ValidationError)으로 거부한다.
      if (opts.radius != null) qs.set('radius', String(Math.min(opts.radius, 20000)));
    }
    // ⚠️ sort 를 **주지 않는다**(카카오 기본 accuracy = 정확도순). 예전엔 좌표가 있으면
    // sort=distance 를 강제했는데, size 상한이 15 라 그 15칸을 **현위치 근처의 무관한 상호**가
    // 채워버려서 정작 찾는 장소가 조회조차 안 됐다(부산 시청 기준 실측:
    // "해운대" → 1위 온천천, 해운대해수욕장은 상위 15에 없음 / "홍대" → 1위 쯔루하시후게츠 명동점).
    // 랭킹 보정으로는 못 고친다 — 이미 조회된 것만 재정렬하기 때문이다.
    // 그래서 **조회는 정확도순(관련성), 정렬은 호출부가 distance 로** 하도록 나눴다.
    // distance 필드는 x·y 만 있으면 sort 와 무관하게 그대로 온다(실측 확인).
    const url = `${BASE}/search/keyword.json?${qs.toString()}`;

    const maskedParams = maskSensitiveParams({ query, x: opts.x, y: opts.y, radius: opts.radius, size: opts.size, sort: 'accuracy' });
    const startedAtNs = process.hrtime.bigint();
    const logResult = (success: boolean, extra: Record<string, unknown>) => {
      const durationMs = Math.round((Number(process.hrtime.bigint() - startedAtNs) / 1e6) * 100) / 100;
      logStructured(this.logger, success ? 'log' : 'warn', 'external_api_call', {
        service: 'kakao-local',
        op: 'search/keyword',
        params: maskedParams,
        durationMs,
        success,
        attempt,
        ...extra,
      });
      void this.stats.record('kakao', success);
    };

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `KakaoAK ${this.key}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      logResult(false, { error: summarizeErrorDetail((e as Error).message) });
      throw new KakaoApiError(`요청 실패: ${(e as Error).message}`, 'KAKAO_UPSTREAM', true);
    }

    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      logResult(false, { httpStatus: res.status, error: summarizeErrorDetail(text) });
      throw new KakaoApiError('JSON 파싱 실패: ' + summarizeErrorDetail(text), 'KAKAO_UPSTREAM', false);
    }
    if (!res.ok) {
      const message = json?.message ?? summarizeErrorDetail(text);
      logResult(false, { httpStatus: res.status, error: message });
      throw new KakaoApiError(`API ${res.status}: ${message}`, String(res.status), res.status >= 500);
    }

    const items = json?.documents ?? [];
    logResult(true, { httpStatus: res.status, resultCount: items.length });
    return { totalCount: json?.meta?.total_count ?? 0, items };
  }

  /**
   * 카테고리 **영역(rect) 검색** — 지도 bbox 라이브 조회용(MAP-BE-016).
   *
   * 기존 searchByCategory(x/y/radius)와 **별개 경로**다. 원형 반경으로는 사각형 뷰포트를 정확히
   * 덮을 수 없어(모서리가 비거나 화면 밖을 긁는다) 카카오가 주는 rect 파라미터를 그대로 쓴다.
   *
   * ⚠️ sort 를 'distance' 로 주면 안 된다 — rect 모드엔 기준 좌표(x/y)가 없어서 거리 정렬이
   * 성립하지 않는다. 'accuracy' 로 고정한다.
   * ⚠️ 카카오 category.json 은 page 당 최대 15건, page 는 1~3 → **카테고리당 최대 45건**이 상한이다.
   *    호출자가 페이지를 돌리며 is_end 로 조기 종료한다(빈 페이지에 호출을 낭비하지 않게).
   *
   * rect 포맷: `서남경도,서남위도,북동경도,북동위도` (x=경도, y=위도 — 순서가 바뀌면 엉뚱한 영역).
   */
  async searchByCategoryInRect(
    categoryGroupCode: string,
    rect: { swLat: number; swLng: number; neLat: number; neLng: number },
    page = 1,
    size = 15,
  ): Promise<KakaoSearchResult & { isEnd: boolean }> {
    return withRetry((attempt) => this.searchByCategoryInRectOnce(categoryGroupCode, rect, page, size, attempt));
  }

  private async searchByCategoryInRectOnce(
    categoryGroupCode: string,
    rect: { swLat: number; swLng: number; neLat: number; neLng: number },
    page: number,
    size: number,
    attempt: number,
  ): Promise<KakaoSearchResult & { isEnd: boolean }> {
    if (!this.key) throw new KakaoApiError('KAKAO_REST_KEY 미설정', 'CONFIG', false);

    const qs = new URLSearchParams({
      category_group_code: categoryGroupCode,
      rect: `${rect.swLng},${rect.swLat},${rect.neLng},${rect.neLat}`,
      page: String(Math.min(Math.max(page, 1), 3)), // 카카오 상한 3
      size: String(Math.min(size, 15)),
      sort: 'accuracy', // rect 엔 기준 좌표가 없어 distance 불가
    });
    const url = `${BASE}/search/category.json?${qs.toString()}`;

    const maskedParams = maskSensitiveParams({ categoryGroupCode, rect: qs.get('rect'), page, size });
    const startedAtNs = process.hrtime.bigint();
    const logResult = (success: boolean, extra: Record<string, unknown>) => {
      const durationMs = Math.round((Number(process.hrtime.bigint() - startedAtNs) / 1e6) * 100) / 100;
      logStructured(this.logger, success ? 'log' : 'warn', 'external_api_call', {
        service: 'kakao-local',
        op: 'search/category-rect',
        params: maskedParams,
        durationMs,
        success,
        attempt,
        ...extra,
      });
      void this.stats.record('kakao', success);
    };

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `KakaoAK ${this.key}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      logResult(false, { error: (e as Error).message });
      throw new KakaoApiError(`카카오 영역검색 실패: ${(e as Error).message}`, 'NETWORK', true);
    }
    if (!res.ok) {
      logResult(false, { status: res.status });
      throw new KakaoApiError(`카카오 영역검색 실패(${res.status})`, 'HTTP', res.status >= 500 || res.status === 429);
    }
    const json = (await res.json().catch(() => null)) as any;
    const items: KakaoPlace[] = json?.documents ?? [];
    logResult(true, { status: res.status, count: items.length });
    return {
      totalCount: json?.meta?.total_count ?? 0,
      items,
      isEnd: json?.meta?.is_end ?? true, // 모르면 끝난 것으로 봐서 추가 호출을 안 한다(보수적)
    };
  }

  private async searchByCategoryOnce(
    categoryGroupCode: string,
    x: string,
    y: string,
    radius: number,
    size: number,
    attempt: number,
  ): Promise<KakaoSearchResult> {
    if (!this.key) throw new KakaoApiError('KAKAO_REST_KEY 미설정', 'CONFIG', false);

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
        attempt, // AI-SRV-012 — 재시도 발생 여부를 기존 구조화 로그만으로 추적 가능하게
        ...extra,
      });
      void this.stats.record('kakao', success); // AI-SRV-012 경량 일일 카운터(실패해도 응답을 막지 않음)
    };

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `KakaoAK ${this.key}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      logResult(false, { error: summarizeErrorDetail((e as Error).message) });
      throw new KakaoApiError(`요청 실패: ${(e as Error).message}`, 'KAKAO_UPSTREAM', true); // 네트워크/타임아웃 → 재시도 대상
    }

    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      logResult(false, { httpStatus: res.status, error: summarizeErrorDetail(text) });
      throw new KakaoApiError('JSON 파싱 실패: ' + summarizeErrorDetail(text), 'KAKAO_UPSTREAM', false);
    }
    if (!res.ok) {
      const message = json?.message ?? summarizeErrorDetail(text);
      logResult(false, { httpStatus: res.status, error: message });
      throw new KakaoApiError(`API ${res.status}: ${message}`, String(res.status), res.status >= 500); // 5xx만 재시도, 4xx는 안 함
    }

    const items = json?.documents ?? [];
    logResult(true, { httpStatus: res.status, resultCount: items.length });
    return { totalCount: json?.meta?.total_count ?? 0, items };
  }

  private async coord2RegionCodeOnce(x: string, y: string, attempt: number): Promise<KakaoRegionResult> {
    if (!this.key) throw new KakaoApiError('KAKAO_REST_KEY is not configured', 'CONFIG', false);

    const qs = new URLSearchParams({
      x,
      y,
      input_coord: 'WGS84',
    });
    const url = `${BASE}/geo/coord2regioncode.json?${qs.toString()}`;

    const maskedParams = maskSensitiveParams({ x, y, input_coord: 'WGS84' });
    const startedAtNs = process.hrtime.bigint();
    const logResult = (success: boolean, extra: Record<string, unknown>) => {
      const durationMs = Math.round((Number(process.hrtime.bigint() - startedAtNs) / 1e6) * 100) / 100;
      logStructured(this.logger, success ? 'log' : 'warn', 'external_api_call', {
        service: 'kakao-local',
        op: 'geo/coord2regioncode',
        params: maskedParams,
        durationMs,
        success,
        attempt,
        ...extra,
      });
      void this.stats.record('kakao', success);
    };

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `KakaoAK ${this.key}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      logResult(false, { error: summarizeErrorDetail((e as Error).message) });
      throw new KakaoApiError(`Request failed: ${(e as Error).message}`, 'KAKAO_UPSTREAM', true);
    }

    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      logResult(false, { httpStatus: res.status, error: summarizeErrorDetail(text) });
      throw new KakaoApiError(
        'Failed to parse JSON: ' + summarizeErrorDetail(text),
        'KAKAO_UPSTREAM',
        res.status >= 500,
      );
    }
    if (!res.ok) {
      const message = json?.message ?? summarizeErrorDetail(text);
      logResult(false, { httpStatus: res.status, error: message });
      throw new KakaoApiError(`API ${res.status}: ${message}`, String(res.status), res.status >= 500);
    }

    const documents: KakaoRegionDocument[] = Array.isArray(json?.documents) ? json.documents : [];
    const legalRegion = documents.find((document) => document.region_type === 'B') ?? documents[0] ?? null;
    logResult(true, { httpStatus: res.status, resultCount: documents.length });
    return { documents, legalRegion };
  }
}
