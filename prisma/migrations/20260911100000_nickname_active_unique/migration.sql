-- 닉네임 유일성 — **활성 유저만**(부분 유니크 인덱스).
--
-- 왜 전체 컬럼 UNIQUE 가 아닌가: 탈퇴 시 AccountService 가 nickname 을 '(탈퇴한 사용자)' 로
-- 덮어쓰기 때문에 **탈퇴자끼리는 항상 중복**이다(2026-09-11 운영 실측: tombstone 12명이 전부
-- 같은 값). 전체 컬럼에 UNIQUE 를 걸면 이 마이그레이션 자체가 실패한다.
-- → `WHERE "deletedAt" IS NULL` 로 활성 유저만 대상으로 한다. 의미상으로도 "지금 쓰이는
--   닉네임끼리만 겹치지 않으면 된다"가 맞다.
--
-- 적용 가능 근거: 같은 실측에서 **활성 18명의 닉네임 중복은 0건**이라 CREATE 가 성공한다.
--
-- ⚠️ Prisma 스키마로는 부분 인덱스를 표현할 수 없어(@@unique 에 where 절이 없다) 수동 SQL 로 둔다
--    — 20260830120000_map_p2_place_cache_spatial_index 와 같은 방식.
--    Prisma 는 부분 인덱스를 introspect 하지 않으므로 스키마에 없어도 드리프트로 잡지 않는다.
--    다만 그래서 P2002 매핑을 신뢰할 수 없어, 애플리케이션 레벨 사전검사(NICKNAME_TAKEN)를
--    함께 둔다. 이 인덱스는 동시 요청 경합을 막는 backstop 역할이다.
CREATE UNIQUE INDEX IF NOT EXISTS "users_nickname_active_key"
  ON "users" ("nickname")
  WHERE "deletedAt" IS NULL;
