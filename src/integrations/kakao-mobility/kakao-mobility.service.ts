import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { logStructured, summarizeErrorDetail } from '../../common/logging/log-format';
import { RetryableError, withRetry } from '../../common/resilience/retry';
import { ExternalApiStatsService } from '../../common/external-stats/external-api-stats.service';

const BASE = 'https://apis-navi.kakaomobility.com/v1';
const TIMEOUT_MS = 5000; // 다른 외부 연동(tour/kakao-local)과 동일 예산

/** 카카오 모빌리티 오류 (원문이 클라이언트로 새지 않게 내부 예외로 변환) */
export class KakaoMobilityError extends Error implements RetryableError {
  constructor(
    message: string,
    readonly code: string = 'KAKAO_MOBILITY_UPSTREAM',
    readonly retryable: boolean = false, // 네트워크/타임아웃/5xx 만 true
  ) {
    super(message);
    this.name = 'KakaoMobilityError';
  }
}

export type KakaoRoutePriority = 'RECOMMEND' | 'TIME' | 'DISTANCE';

export interface KakaoDirectionsRoute {
  result_code: number;
  result_msg: string;
  summary?: {
    distance: number;
    duration: number;
    priority?: string;
    fare?: { taxi?: number; toll?: number };
  };
  sections?: {
    distance: number;
    duration: number;
    roads?: { name?: string; distance: number; duration: number; vertexes: number[] }[];
  }[];
}

export interface KakaoDirectionsResult {
  routes: KakaoDirectionsRoute[];
}

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * 카카오 모빌리티 길찾기(자동차) 저수준 클라이언트.
 *
 * ⚠️ **이 API 는 자동차 경로만 준다.** `vehicle=TRANSIT|WALK|BICYCLE` 을 붙여도 HTTP 200 +
 * "길찾기 성공" 이 오지만 **파라미터가 조용히 무시되고 자동차 결과가 그대로 반환된다**
 * (2026-08-30 실호출 실측: 네 수단 모두 distance 6308 / duration 1096 / taxi 9700 동일).
 * 수단별 전용 경로(/v1/walk|bicycle|transit/directions)는 전부 404.
 * → 그래서 이 서비스는 **vehicle 파라미터를 아예 안 보낸다**(보내봐야 무의미하고, 나중에
 * "수단을 넘겼으니 반영됐겠지"라는 오해를 부른다). 미지원 수단 판정은 상위 MapDirectionsService 가
 * 외부 호출 전에 short-circuit 으로 처리한다.
 *
 * 키(KAKAO_REST_KEY)는 Authorization 헤더로만 나가고 URL·로그·응답 어디에도 담기지 않는다.
 */
@Injectable()
export class KakaoMobilityService {
  private readonly logger = new Logger(KakaoMobilityService.name);
  private readonly key: string;

  constructor(
    config: ConfigService,
    private readonly stats: ExternalApiStatsService,
  ) {
    // Kakao Local·카카오 로그인과 같은 REST 키를 쓴다(카카오는 앱 단위 REST 키 하나를 공유).
    this.key = config.get<string>('KAKAO_REST_KEY') ?? '';
    if (!this.key) this.logger.warn('KAKAO_REST_KEY 미설정 — 길찾기(POST /map/directions) 호출이 실패한다');
  }

  /** 자동차 경로 조회. 실패 시 KakaoMobilityError(네트워크/5xx 만 재시도). */
  async carDirections(origin: LatLng, destination: LatLng, priority: KakaoRoutePriority = 'RECOMMEND'): Promise<KakaoDirectionsResult> {
    return withRetry((attempt) => this.carDirectionsOnce(origin, destination, priority, attempt));
  }

  private async carDirectionsOnce(
    origin: LatLng,
    destination: LatLng,
    priority: KakaoRoutePriority,
    attempt: number,
  ): Promise<KakaoDirectionsResult> {
    if (!this.key) throw new KakaoMobilityError('KAKAO_REST_KEY 미설정', 'CONFIG', false);

    // ⚠️ 카카오는 "경도,위도"(x,y) 순서다 — 우리 내부 표기(lat,lng)와 반대라 여기서 한 번만 뒤집는다.
    const qs = new URLSearchParams({
      origin: `${origin.lng},${origin.lat}`,
      destination: `${destination.lng},${destination.lat}`,
      priority,
    });
    const url = `${BASE}/directions?${qs.toString()}`;

    // 개인정보: 출발/도착 좌표는 구조화 로그에 남기지 않는다(DATA-009-④ — 현위치는 경로 계산에만
    // 쓰고 장기 보관 금지). 로그엔 우선순위·성공여부·소요시간 같은 운영 지표만.
    const startedAtNs = process.hrtime.bigint();
    const logResult = (success: boolean, extra: Record<string, unknown>) => {
      const durationMs = Math.round((Number(process.hrtime.bigint() - startedAtNs) / 1e6) * 100) / 100;
      logStructured(this.logger, success ? 'log' : 'warn', 'external_api_call', {
        service: 'kakao-mobility',
        op: 'directions',
        params: { priority }, // 좌표 제외(의도적)
        durationMs,
        success,
        attempt,
        ...extra,
      });
      void this.stats.record('kakao', success); // 카카오 일일 카운터 공유
    };

    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `KakaoAK ${this.key}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      logResult(false, { error: summarizeErrorDetail((e as Error).message) });
      throw new KakaoMobilityError(`요청 실패: ${(e as Error).message}`, 'KAKAO_MOBILITY_UPSTREAM', true);
    }

    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      logResult(false, { httpStatus: res.status, error: summarizeErrorDetail(text) });
      throw new KakaoMobilityError('JSON 파싱 실패: ' + summarizeErrorDetail(text), 'KAKAO_MOBILITY_UPSTREAM', false);
    }
    if (!res.ok) {
      const message = json?.msg ?? json?.message ?? summarizeErrorDetail(text);
      logResult(false, { httpStatus: res.status, error: message });
      throw new KakaoMobilityError(`API ${res.status}: ${message}`, String(res.status), res.status >= 500);
    }

    const routes: KakaoDirectionsRoute[] = json?.routes ?? [];
    logResult(true, { httpStatus: res.status, routeCount: routes.length, resultCode: routes[0]?.result_code });
    return { routes };
  }
}
