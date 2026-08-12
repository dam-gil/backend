// MP-BE-001/002 흡수(P3) — 프로필(이름·소개) 서버검증 상수. MP 원안 값 그대로 채택(이미 확정된
// 완료조건 숫자라 다를 이유 없음) — signup/updateMe 둘 다 이 상수를 공유해서 가입 시점과 수정
// 시점의 이름 규칙이 서로 어긋나지 않게 한다. 기존 저장된 닉네임엔 소급 영향 없음(입력검증만).
export const PROFILE_NAME_MIN_LENGTH = 1;
export const PROFILE_NAME_MAX_LENGTH = 30;
/** 한글/영문/숫자/공백만 허용(특수문자 금지) */
export const PROFILE_NAME_PATTERN = /^[가-힣a-zA-Z0-9\s]+$/;

export const PROFILE_BIO_MAX_LENGTH = 500;
