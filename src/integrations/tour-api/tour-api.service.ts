import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const BASE = 'https://apis.data.go.kr/B551011/KorService2';
const COMMON = { MobileOS: 'ETC', MobileApp: 'Triplog', _type: 'json' };

/** 외부 관광 API 오류 (클라이언트로 원문이 새지 않게 내부 예외로 변환) */
export class TourApiError extends Error {
  constructor(
    message: string,
    readonly code: string = 'TOUR_UPSTREAM',
  ) {
    super(message);
    this.name = 'TourApiError';
  }
}

export interface TourApiResult {
  totalCount: number;
  items: Record<string, any>[];
}

/**
 * TourAPI(KorService2) 저수준 클라이언트.
 * 프로토타입 prototype/server.js 의 callTourApi 를 이식(검증된 계약).
 * 모든 관광 데이터는 이 레이어만 통과한다.
 */
@Injectable()
export class TourApiService {
  private readonly logger = new Logger(TourApiService.name);
  private readonly key: string;

  constructor(config: ConfigService) {
    this.key = config.get<string>('TOUR_API_KEY') ?? '';
    if (!this.key) this.logger.warn('TOUR_API_KEY 미설정 — /places·/festivals 호출이 실패한다');
  }

  async call(op: string, params: Record<string, string | number | undefined>): Promise<TourApiResult> {
    if (!this.key) throw new TourApiError('TOUR_API_KEY 미설정', 'CONFIG');

    const qs = new URLSearchParams({ serviceKey: this.key, ...COMMON });
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const url = `${BASE}/${op}?${qs.toString()}`;

    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    } catch (e) {
      throw new TourApiError(`요청 실패: ${(e as Error).message}`);
    }

    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      // 키 오류 시 XML/HTML 이 올 수 있음
      throw new TourApiError('JSON 파싱 실패(키 오류 가능): ' + text.slice(0, 160));
    }

    const header = json?.response?.header;
    if (!header) throw new TourApiError('비정상 응답: ' + text.slice(0, 160));
    if (header.resultCode !== '0000') {
      throw new TourApiError(`API ${header.resultCode}: ${header.resultMsg}`);
    }

    const body = json.response.body;
    const item = body?.items?.item;
    const items = !item ? [] : Array.isArray(item) ? item : [item];
    return { totalCount: body?.totalCount ?? 0, items };
  }
}
