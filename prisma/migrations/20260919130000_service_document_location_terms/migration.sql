-- 위치기반 서비스 이용약관 문서 타입 추가(2026-09-19).
--
-- additive 다: enum 값만 늘리고 기존 행은 건드리지 않는다(백필 0, 파괴적 연산 0).
-- PG 12+ 에서 ALTER TYPE ... ADD VALUE 는 트랜잭션 안에서 실행 가능하고, 금지되는 건 **같은
-- 트랜잭션에서 그 새 값을 USE** 하는 것뿐이다 — 여기서는 값만 추가하므로 prisma migrate deploy 의
-- 트랜잭션 래핑을 그대로 통과한다(프로드 PG 16.4 에서 BEGIN/ADD VALUE/ROLLBACK 으로 실측 확인).
--
-- ⚠️ enum 값 제거는 Postgres 가 지원하지 않는다. 구버전 앱으로 롤백해도 이 값은 남지만, 그 값을
--    쓰는 행이 없으면 무해하다(실질적으로 되돌릴 일이 없는 변경).
ALTER TYPE "ServiceDocumentType" ADD VALUE 'location_terms';
