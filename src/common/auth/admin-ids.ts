import { ConfigService } from '@nestjs/config';

/**
 * `.env` ADMIN_USER_IDS(쉼표구분 사용자 id) 파싱 — **단일 소스**.
 *
 * AdminGuard 안에 인라인으로만 있던 걸 꺼냈다. 사용자 검색이 운영자 계정을 결과에서 빼려면
 * 같은 목록이 필요한데, 파싱을 두 벌로 복사하면 한쪽만 고쳐졌을 때 "가드는 막는데 검색에는
 * 뜨는" 식으로 조용히 갈린다.
 *
 * 미설정이면 빈 배열 — 가드 쪽은 "운영자 없음 → 전부 403"(안전 기본값)이 되고,
 * 검색 쪽은 제외 대상이 없어 기존 동작 그대로다.
 */
export function adminUserIds(config: ConfigService): string[] {
  return (config.get<string>('ADMIN_USER_IDS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 검색 등 Prisma `notIn` 에 바로 넣기 위한 BigInt 형태. 숫자가 아닌 값은 버린다. */
export function adminUserIdsAsBigInt(config: ConfigService): bigint[] {
  return adminUserIds(config)
    .filter((s) => /^\d+$/.test(s))
    .map((s) => BigInt(s));
}
