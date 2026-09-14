-- 테스트/스모크 계정을 사용자 검색(GET /search/users)에서 제외하기 위한 플래그.
-- 계정 자체는 지우지 않는다 — 스모크 계정은 배포 검증에 계속 쓰이고, soft-delete 하면 그 계정이
-- 쓴 공개 다이어리의 작성자까지 "(탈퇴한 사용자)" 로 바뀐다. 검색 노출만 끄는 게 목적이다.
--
-- default false 라 기존 행은 전부 false 로 채워지고(백필 불필요), 구버전 코드로 롤백해도
-- Prisma 가 모르는 컬럼이라 SELECT/INSERT 에서 그냥 빠진다(INSERT 시엔 DB default 가 채움).
ALTER TABLE "users" ADD COLUMN "isTest" BOOLEAN NOT NULL DEFAULT false;

-- 기존 테스트 계정 백필.
--   · @test.com    — deploytest(1)·smoketest(2)·kakaosmoke(3)·corssmoke(4)
--   · @example.com — privacyverify(7)·string(14)·담길유저(30)·damgil user(31)
--   · id=9         — 프론트테스트(frontend-test@triplog.app). 도메인 규칙에 안 걸려 명시 지정한다.
-- 실사용자(naver/gmail)와 운영자 admin(@damgil.kr)은 이 조건에 걸리지 않는 것을 실데이터로 확인했다.
-- openapi(24, openapi@gmail.com)는 성격이 애매해 일단 실사용자로 둔다 — 빼려면 여기에 id 를 추가할 것.
UPDATE "users"
   SET "isTest" = true
 WHERE email LIKE '%@test.com'
    OR email LIKE '%@example.com'
    OR id = 9;
