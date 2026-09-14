/**
 * 사진 파생본 키 파생 규칙 — **단일 소스**.
 *
 * `media.processor.ts` 가 원본(`.../original.jpg`) 옆에 `thumb`(200) / `list`(480) / `detail`(1080)
 * 을 만들어 두는데, 키를 계산하는 정규식이 processor·service 두 곳에 손으로 복사돼 있었다.
 * 표지 렌더 썸네일 때문에 trips·feed 까지 같은 계산이 필요해지면서 4벌이 될 참이라 여기로 모은다
 * (규칙이 흩어지면 한쪽만 고쳐졌을 때 조용히 404 나는 URL 이 나간다).
 */
export type MediaDerivative = 'thumb' | 'list' | 'detail';

/** 원본 storageKey 에서 파생본이 놓이는 디렉터리 prefix 를 얻는다. */
export function mediaBaseKey(storageKey: string): string {
  return storageKey.replace(/\/original\.[^/]+$/, '');
}

/**
 * 파생본 키. 파생본은 원본 포맷과 무관하게 항상 jpg 다(sharp 가 그렇게 굽는다 — PNG 스냅샷을
 * 올려도 파생본은 .jpg).
 */
export function mediaDerivativeKey(storageKey: string, kind: MediaDerivative): string {
  return `${mediaBaseKey(storageKey)}/${kind}.jpg`;
}
