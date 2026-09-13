import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { KakaoMobilityService, LatLng } from '../../integrations/kakao-mobility/kakao-mobility.service';

/** MAP-DATA-010 — 요청 가능한 이동수단(규격상 4종). 실제 지원 여부는 아래 SUPPORTED_MODES 참고. */
export const TRAVEL_MODES = ['CAR', 'TRANSIT', 'WALK', 'BICYCLE'] as const;
export type TravelMode = (typeof TRAVEL_MODES)[number];

/**
 * ⚠️ **실제로 경로가 나오는 수단은 CAR 하나뿐이다**(2026-08-30 실호출 실측).
 *
 * 카카오 모빌리티 REST 는 `vehicle=TRANSIT|WALK|BICYCLE` 을 붙여도 HTTP 200 + "길찾기 성공"을
 * 주는데, 결과가 CAR 과 완전히 동일했다(distance 6308 / duration 1096 / taxi 9700) — 즉 파라미터가
 * 조용히 무시되고 자동차 경로가 그대로 온다. 이걸 "지원됨"으로 처리하면 도보 6.3km 를 18분으로
 * 안내하는 오정보가 된다. 수단별 전용 엔드포인트도 전부 404.
 *
 * 대중교통은 별도 상품(ODsay 등)·별도 키가 필요하고 지금 발급된 키로는 불가하다.
 * → 미지원 수단은 **외부 호출을 아예 하지 않고**(쿼터·지연 낭비 방지) unsupported 상태로 즉시 반환한다.
 */
export const SUPPORTED_MODES: readonly TravelMode[] = ['CAR'];

export const UNSUPPORTED_REASON = 'PROVIDER_UNSUPPORTED';

/**
 * MAP-BE-013 — **안내 연결(navigate) 전용** 지원수단. 위 SUPPORTED_MODES(모빌리티 REST 제약)와
 * 의도적으로 분리한다.
 *
 * 이유: SUPPORTED_MODES 가 CAR 뿐인 건 "우리가 폴리라인을 그릴 수 있는 수단"의 한계일 뿐인데,
 * navigate 는 경로를 직접 그리지 않고 **카카오 앱에 넘기기만** 한다. 카카오맵 URL 스킴은 도보·
 * 대중교통·자전거를 모두 지원하므로(아래 KAKAOMAP_BY 참고) 모빌리티 REST 의 제약에 묶일 이유가 없다.
 * directions(폴리라인)는 이 상수를 쓰지 않는다 — 그쪽은 SUPPORTED_MODES 그대로다.
 */
export const NAVIGATE_SUPPORTED_MODES: readonly TravelMode[] = TRAVEL_MODES;

/**
 * 카카오맵 URL 스킴의 이동수단 파라미터(`by`) 매핑.
 * 출처: KakaoMapsSDK v2 for Android — URL Scheme 공식 문서
 * https://apis.map.kakao.com/android_v2/docs/api-guide/urlscheme/
 *   형식: kakaomap://route?sp={위도},{경도}&ep={위도},{경도}&by={car|publictransit|foot|bicycle}
 *   ⚠️ 좌표는 **위도,경도** 순서다(모빌리티 REST 의 x=경도/y=위도와 반대 — 섞지 말 것).
 */
export const KAKAOMAP_BY: Record<TravelMode, string> = {
  CAR: 'car',
  TRANSIT: 'publictransit',
  WALK: 'foot',
  BICYCLE: 'bicycle',
};

export function isNavigateSupported(mode: TravelMode): boolean {
  return NAVIGATE_SUPPORTED_MODES.includes(mode);
}

/** MAP-DATA-011 — 공통 경로 결과 구조(provider 중립). 다른 provider 를 붙여도 이 모양은 유지. */
export interface NormalizedRoute {
  /** API 가 실제로 준 경로만 표기한다 — 가짜 대안을 만들어내지 않는다(011-⑥). */
  routeType: 'recommended' | 'alternative';
  distanceMeters: number;
  durationSeconds: number;
  /** provider 가 준 것만 채움(도보처럼 비용 개념이 없으면 아예 생략). */
  cost?: { taxiFare?: number; tollFare?: number };
  /** 경로 좌표열. 내부 표기는 항상 {lat,lng}. */
  polyline: LatLng[];
}

export interface DirectionsResult {
  mode: TravelMode;
  supported: boolean;
  reason?: string;
  provider: string | null;
  routes: NormalizedRoute[];
}

@Injectable()
export class MapDirectionsService {
  constructor(private readonly kakaoMobility: KakaoMobilityService) {}

  isSupported(mode: TravelMode): boolean {
    return SUPPORTED_MODES.includes(mode);
  }

  /**
   * MAP-BE-010/011/012 — 경로 조회.
   * 012(이동수단 변경)는 별도 엔드포인트가 필요 없다: 서버가 상태를 안 들고 있어서 같은 출발·도착에
   * mode 만 바꿔 재호출하면 그대로 유지된다.
   */
  async getDirections(origin: LatLng, destination: LatLng, mode: TravelMode): Promise<DirectionsResult> {
    this.assertCoordinate(origin, 'origin');
    this.assertCoordinate(destination, 'destination');

    // 미지원 수단은 외부 호출 없이 즉시 반환 — 에러가 아니라 "정의된 상태"다(010-④⑥, 012).
    if (!this.isSupported(mode)) {
      return { mode, supported: false, reason: UNSUPPORTED_REASON, provider: null, routes: [] };
    }

    let result;
    try {
      result = await this.kakaoMobility.carDirections(origin, destination);
    } catch (e) {
      // 외부 장애가 지도·상세 기능까지 죽이면 안 되므로 표준 에러로 변환해 이 호출만 실패시킨다(§2-2).
      throw new ServiceUnavailableException({
        code: 'DIRECTIONS_UPSTREAM_FAILED',
        message: '길찾기 서비스를 일시적으로 사용할 수 없습니다',
        detail: { mode },
      });
    }

    const routes: NormalizedRoute[] = [];
    for (const [idx, route] of result.routes.entries()) {
      // result_code 0 이 아니면 경로를 못 찾은 것(예: 도달 불가) — 가짜로 채우지 않고 건너뛴다.
      if (route.result_code !== 0 || !route.summary) continue;
      routes.push({
        // 카카오는 현재 대안 경로를 안 준다(alternatives=true 로도 routes 1개) — 첫 번째만 추천,
        // 혹시 provider 가 여러 개를 주기 시작하면 나머지는 대안으로 자동 분류된다.
        routeType: idx === 0 ? 'recommended' : 'alternative',
        distanceMeters: route.summary.distance,
        durationSeconds: route.summary.duration,
        ...(route.summary.fare ? { cost: { taxiFare: route.summary.fare.taxi, tollFare: route.summary.fare.toll } } : {}),
        polyline: this.toPolyline(route),
      });
    }

    return { mode, supported: true, provider: 'kakao-mobility', routes };
  }

  /**
   * sections[].roads[].vertexes 는 **[lng, lat, lng, lat, ...] flat 배열**이다.
   * 우리 내부 표기(lat 먼저)와 순서가 반대라 변환 실수가 잦은 지점 — 여기 한 곳에서만 뒤집는다.
   */
  private toPolyline(route: { sections?: { roads?: { vertexes: number[] }[] }[] }): LatLng[] {
    const out: LatLng[] = [];
    for (const section of route.sections ?? []) {
      for (const road of section.roads ?? []) {
        const v = road.vertexes ?? [];
        for (let i = 0; i + 1 < v.length; i += 2) {
          out.push({ lat: v[i + 1], lng: v[i] }); // v[i]=lng, v[i+1]=lat
        }
      }
    }
    return out;
  }

  private assertCoordinate(c: LatLng, field: string) {
    if (
      !Number.isFinite(c?.lat) ||
      !Number.isFinite(c?.lng) ||
      c.lat < -90 ||
      c.lat > 90 ||
      c.lng < -180 ||
      c.lng > 180
    ) {
      throw new BadRequestException({
        code: 'VALIDATION',
        message: `${field} 좌표가 올바르지 않습니다`,
        detail: { field },
      });
    }
  }
}

/**
 * MAP-BE-013 — 외부 안내(내비) 연결 파라미터.
 * 자체 turn-by-turn 은 구현하지 않는다 — 카카오내비 앱/웹으로 넘길 파라미터만 만든다.
 * 미지원 수단이면 링크를 만들지 않고 unsupported 상태를 그대로 돌려준다(안내 시작 전 수단 확인).
 */
export interface NavigateParams {
  mode: TravelMode;
  supported: boolean;
  reason?: string;
  deepLink: string | null;
  webUrl: string | null;
  handoff: string;
}

export function buildNavigateParams(
  destination: LatLng,
  destinationName: string | undefined,
  mode: TravelMode,
): NavigateParams {
  if (!isNavigateSupported(mode)) {
    return { mode, supported: false, reason: UNSUPPORTED_REASON, deepLink: null, webUrl: null, handoff: 'none' };
  }

  // 어느 스킴을 쓰든 출발지(sp)는 싣지 않는다 — 카카오 앱이 현위치를 출발지로 잡으므로 불필요하고,
  // 딥링크가 로그·클립보드로 새더라도 사용자의 현위치가 노출되지 않는다(DATA-009-④와 같은 취지).
  const name = encodeURIComponent(destinationName?.slice(0, 60) || '목적지');

  // CAR 는 기존 카카오내비 경로를 그대로 둔다 — 내비 스킴은 목적지 '이름'을 실을 수 있어서
  // 안내 화면에 실제 장소명이 뜬다(kakaomap://route 에는 이름 파라미터가 없다). 잘 동작하는
  // 경로를 라벨까지 버려가며 통일할 이유가 없어 수단별로 스킴을 나눈다.
  if (mode === 'CAR') {
    return {
      mode,
      supported: true,
      deepLink: `kakaonavi://navigate?name=${name}&x=${destination.lng}&y=${destination.lat}&coord_type=wgs84`,
      webUrl: `https://map.kakao.com/link/to/${name},${destination.lat},${destination.lng}`,
      handoff: 'external-navi',
    };
  }

  // 도보·대중교통·자전거 — 카카오맵 길찾기 스킴. 좌표는 위도,경도 순서(KAKAOMAP_BY 주석 참고).
  const ep = `${destination.lat},${destination.lng}`;
  const by = KAKAOMAP_BY[mode];
  return {
    mode,
    supported: true,
    deepLink: `kakaomap://route?ep=${ep}&by=${by}`,
    // 문서의 모바일웹 폴백은 http 표기지만 https 로 올린다 — iOS ATS 가 평문 http 를 막는다.
    webUrl: `https://m.map.kakao.com/scheme/route?ep=${ep}&by=${by}`,
    handoff: 'external-map',
  };
}
