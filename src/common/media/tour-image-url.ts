/**
 * TourAPI 이미지 URL 정규화 — http → https 승격.
 *
 * ## 왜 필요한가
 *
 * TourAPI 는 같은 이미지 호스트(tong.visitkorea.or.kr)를 **오퍼레이션마다, 콘텐츠마다 제각각**
 * http/https 로 내려준다. 2026-09-20 운영 실측:
 *
 *   | 필드                        | 출처                | 스킴                       |
 *   |-----------------------------|---------------------|----------------------------|
 *   | /festivals 의 firstimage    | searchFestival2     | https (273건 중 272건)     |
 *   | 상세 common.firstimage      | detailCommon2       | 혼재(http/https/빈값)      |
 *   | 상세 images[]               | detailImage2        | 혼재(한 축제는 7건 전부 http) |
 *   | 상세 related[].img          | locationBasedList2  | **전수 http**              |
 *
 * 앱은 https 라 http 이미지는 mixed content 로 차단된다 → 이미지 자리가 검게 뜬다.
 * 특히 related("근처 축제")는 전수 http 라 **한 장도 안 보였다**.
 *
 * ## 규칙
 *
 * TourAPI 이미지 호스트에만 적용한다. 임의 호스트를 https 로 올리면 https 를 안 받는 곳에서
 * 오히려 멀쩡하던 이미지가 죽는다 — 우리가 https 응답을 실제로 확인한 호스트만 승격한다.
 * (http/https 양쪽 다 200 을 주는 걸 2026-09-20 실측 확인했다.)
 *
 * 빈 값·null·undefined 는 그대로 통과시킨다 — "이미지 없음"은 호출부가 판단할 정상 상태이고,
 * 여기서 빈 문자열을 null 로 바꾸거나 하면 기존 응답 계약이 깨진다.
 */

/** https 로 승격할 TourAPI 이미지 호스트. 늘릴 땐 https 200 을 먼저 확인할 것. */
const TOUR_IMAGE_HOSTS = ['tong.visitkorea.or.kr'];

const HTTP_TOUR_IMAGE = new RegExp(`^http://(${TOUR_IMAGE_HOSTS.map((h) => h.replace(/\./g, '\\.')).join('|')})`, 'i');

/**
 * 이미지 URL 한 건을 https 로 승격한다.
 * 대상 호스트가 아니거나 이미 https 면 원본을 그대로 돌려준다.
 */
export function toHttpsTourImage(url: string): string;
export function toHttpsTourImage(url: null): null;
export function toHttpsTourImage(url: undefined): undefined;
export function toHttpsTourImage(url: string | null | undefined): string | null | undefined;
export function toHttpsTourImage(url: string | null | undefined): string | null | undefined {
  if (!url) return url;
  return url.replace(HTTP_TOUR_IMAGE, 'https://$1');
}

/** 이미지 URL 배열을 승격한다(원소 순서·개수 유지). */
export function toHttpsTourImages(urls: (string | null | undefined)[]): string[] {
  return urls.filter((u): u is string => Boolean(u)).map((u) => toHttpsTourImage(u));
}

/**
 * TourAPI item 에서 대표 이미지를 고르고 https 로 승격한다.
 * firstimage 가 비고 firstimage2(썸네일)만 오는 편차가 있어 둘 중 있는 쪽을 쓴다.
 * 둘 다 없으면 null.
 */
export function pickTourImage(item: {
  firstimage?: string | null;
  firstimage2?: string | null;
}): string | null {
  const raw = String(item.firstimage || item.firstimage2 || '').trim();
  return raw ? toHttpsTourImage(raw) : null;
}
