// MP-BE-001/002 흡수(P3) — 프로필(이름·소개) 서버검증 상수. MP 원안 값 그대로 채택(이미 확정된
// 완료조건 숫자라 다를 이유 없음) — signup/updateMe 둘 다 이 상수를 공유해서 가입 시점과 수정
// 시점의 이름 규칙이 서로 어긋나지 않게 한다. 기존 저장된 닉네임엔 소급 영향 없음(입력검증만).
export const PROFILE_NAME_MIN_LENGTH = 2;
export const PROFILE_NAME_MAX_LENGTH = 20;

/**
 * 닉네임 허용 문자 — 인스타그램 핸들 스타일(영문·숫자·밑줄·점). 한글·공백·그 외 특수문자는 불가.
 *
 * ⚠️ 기존 저장값에는 소급 적용하지 않는다(grandfather) — 2026-09-11 실측 기준 활성 18명 중 3명이
 * 이 규칙을 위반한다(한글 2, 공백 1, 전부 테스트·팀 계정). 저장된 닉네임을 강제로 바꾸면
 * 그 유저의 표시 이름이 임의로 변하므로 건드리지 않고, **입력 검증만** 강화한다.
 * 대신 그 유저가 닉네임을 "수정하려는 순간"에는 새 규칙을 통과해야 한다(의도된 동작).
 */
export const PROFILE_NAME_PATTERN = /^[a-zA-Z0-9._]+$/;

/** 검증 실패 메시지 — 허용 문자를 사용자가 바로 알 수 있게 나열한다. */
export const PROFILE_NAME_PATTERN_MESSAGE =
  '닉네임은 영문·숫자·밑줄(_)·점(.)만 사용할 수 있습니다(한글·공백 불가).';

export const PROFILE_BIO_MAX_LENGTH = 500;

/**
 * `User.status` 값 도메인 — **단일 소스**(④, 2026-09-17).
 *
 * 컬럼이 String 이라(enum 아님) 값이 코드 곳곳에 문자열 리터럴로 흩어져 있었다. 실제로 쓰이던 값은
 * `active`(기본값)와 `deleted`(탈퇴 tombstone) 둘뿐이고, 여기에 운영자 정지 `suspended` 를 더한다.
 *
 * ⚠️ `deleted` 와 `suspended` 는 다르다:
 *   · deleted   — 본인 탈퇴. `deletedAt` 도 함께 세팅되고 콘텐츠는 이미 하드삭제돼 되돌릴 수 없다.
 *   · suspended — 운영자 정지. `deletedAt` 은 없고 콘텐츠도 남아 있어 해제하면 그대로 복귀한다.
 * 그래서 로그인 차단 판정은 `deletedAt` 이 아니라 **`status !== 'active'`** 로 해야 둘 다 잡힌다
 * (`deletedAt` 만 보면 정지 계정이 그대로 로그인된다 — 2026-09-17 이전의 실제 구멍).
 */
export const USER_STATUS = {
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
  DELETED: 'deleted',
} as const;
export type UserStatus = (typeof USER_STATUS)[keyof typeof USER_STATUS];

/** 로그인·토큰 재발급이 허용되는 유일한 상태. */
export function isLoginAllowed(status: string): boolean {
  return status === USER_STATUS.ACTIVE;
}
