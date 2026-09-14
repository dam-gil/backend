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

/**
 * 사진이면 파생본 키, **영상이면 storageKey 그대로**.
 *
 * ⚠️ 영상에 파생본 규칙을 적용하면 안 된다. 인코딩이 끝난 영상은 storageKey 가
 * `media/{owner}/{id}/play.mp4` 로 바뀌는데(media.processor 가 트랜스코딩 결과로 갱신),
 * 여기엔 `/original.xxx` 패턴이 없어 위 replace 가 불발한다 —
 *   `media/28/82/play.mp4` → `media/28/82/play.mp4/list.jpg` (존재하지 않는 키, 404)
 * 영상은 재생용 play.mp4 와 대표프레임 thumb.jpg 만 있고 list/detail 자체가 없다.
 *
 * 판정은 media.service.get() 과 같은 규칙(mime 기반)을 쓴다 — 규칙이 두 벌이 되면
 * 한쪽만 고쳐졌을 때 영상 URL 이 조용히 깨진다.
 */
export function mediaVariantKey(
  storageKey: string,
  mime: string | null | undefined,
  kind: MediaDerivative,
): string {
  const isImage = !!mime && !mime.startsWith('video/');
  return isImage ? mediaDerivativeKey(storageKey, kind) : storageKey;
}
