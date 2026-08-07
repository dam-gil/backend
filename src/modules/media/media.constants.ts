/** TR-SRV-002 — 허용 미디어 형식/용량 화이트리스트. 숏폼 앱 범위로 좁게(웹 클라이언트가 webm 등을
 *  필요로 하면 그때 여기만 넓히면 됨 — 다른 코드는 이 상수만 참조).
 */
export const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
};

export const ALLOWED_MIMES = Object.keys(MIME_EXT);

export type MediaKind = 'image' | 'video';

export function mediaKind(mime: string): MediaKind {
  return mime.startsWith('video/') ? 'video' : 'image';
}

export const MAX_BYTES: Record<MediaKind, number> = {
  image: 10 * 1024 * 1024, // 10MB
  video: 50 * 1024 * 1024, // 50MB
};

/**
 * presigned GET TTL(초, TR-SRV-006) — 유출 시 URL 유효 창을 최소화하기 위해 명시 상수로 분리.
 * media.service.ts/trips.service.ts 의 모든 presignGet 호출부가 이 값을 명시 전달(암묵적 SDK
 * 기본값에 기대지 않음). 5~15분 권장 범위 중 하단 유지 — 더 줄이면 피드/타임라인에서 만료로
 * 인한 재요청이 늘어날 수 있어 트레이드오프.
 */
export const S3_PRESIGN_TTL_SECONDS = 300;

/**
 * TR-SRV-005 — 공개 다이어리(visibility='public', !isDeleted) 미디어 전용 presign TTL. 이미 누구나
 * 볼 수 있는 콘텐츠라 URL이 오래 살아도 006 관점의 유출이 아님 — 길게 둬서 같은 URL 재사용 창(=캐시
 * 효과가 발생하는 유일한 구간)을 늘린다. 비공개 미디어(S3_PRESIGN_TTL_SECONDS)는 절대 이 값을 쓰지
 * 않음 — 006 접근제어의 짧은 유출창 유지가 우선.
 */
export const PUBLIC_S3_PRESIGN_TTL_SECONDS = 3600;

/**
 * TR-SRV-005 — presigned GET 응답 Cache-Control. ready 상태 미디어의 storageKey/thumbKey 등은
 * 그 시점 이후 다시 안 바뀌므로(불변) immutable 사용 가능. 비공개는 반드시 `private`(공유 캐시 금지
 * — 006 접근제어 유지, 절대 `public`으로 안 나감), 공개는 `public`(이미 누구나 보는 콘텐츠라 CDN·
 * 공유 캐시에 얹혀도 무해). max-age 는 각 TTL과 맞춤 — presign 자체가 만료된 뒤엔 캐시된 응답이
 * 남아있어도 어차피 그 정확한 URL로 재요청할 일이 없어지므로 TTL보다 길게 둘 이유가 없다.
 */
export const PRIVATE_MEDIA_CACHE_CONTROL = `private, max-age=${S3_PRESIGN_TTL_SECONDS}, immutable`;
export const PUBLIC_MEDIA_CACHE_CONTROL = `public, max-age=${PUBLIC_S3_PRESIGN_TTL_SECONDS}, immutable`;

/**
 * TR-SRV-007 — 정리 스크립트(scripts/media-cleanup.ts)의 유예기간. `Media.orphanedAt` 이 이
 * 시간만큼 지나야 정리 대상이 됨 — 실수 detach·업로드 중단 등을 복구할 여지를 둔다.
 */
export const PENDING_GRACE_HOURS = 24; // status pending/encoding — 업로드 후 complete() 안 하고 방치
export const ORPHAN_GRACE_DAYS = 7; // status ready/failed — 어디에도 안 붙어있게 된 지 오래된 것
export const TRIP_DELETED_GRACE_DAYS = 30; // 소프트삭제된 다이어리 소속 미디어(트립 자체는 안 지움, 미디어만)

/**
 * 실제 업로드된 바이트의 매직넘버 검사 — Content-Type 헤더는 클라이언트가 자유롭게 주장할 수
 * 있는 값이라(presigned PUT은 Content-Type을 서명 대상에 안 넣음), 헤더만 믿으면 확장자를 속인
 * 실행파일 등을 못 거른다. 파일 앞부분 시그니처로 실제 포맷을 이중 확인한다.
 */
export const MAGIC_BYTES: Record<string, (buf: Buffer) => boolean> = {
  'image/jpeg': (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) =>
    b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (b) =>
    b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP',
  'video/mp4': (b) => b.length >= 8 && b.subarray(4, 8).toString('ascii') === 'ftyp',
  'video/quicktime': (b) => b.length >= 8 && b.subarray(4, 8).toString('ascii') === 'ftyp',
};
