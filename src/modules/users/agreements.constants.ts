// 동의 항목 공통 상수 — auth.service.ts(가입 시 최초 검증)와 users.service.ts(조회/변경/이력) 공유.
// 한쪽만 고치면 정책이 새는 걸 막기 위해 단일 소스로 둠.
export const AGREEMENT_VERSION = '2026-07-12'; // 현재 약관 버전 (변경 시 올리고 UserAgreement.version 에 기록)
export const REQUIRED_AGREEMENTS = ['terms', 'privacy', 'age14'] as const;
export const OPTIONAL_AGREEMENTS = ['location', 'marketing', 'push', 'taste'] as const;
export const ALL_AGREEMENT_DOC_TYPES = [...REQUIRED_AGREEMENTS, ...OPTIONAL_AGREEMENTS] as const;
