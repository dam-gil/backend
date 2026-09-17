-- 운영자 조치(④) — 콘텐츠 숨김 + 신고목록 조회 인덱스. 애플 재심사 대응.
--
-- 전부 additive 다: 새 컬럼 2개는 nullable(기본 NULL = "숨겨지지 않음")이라 백필이 필요 없고,
-- 구버전 코드로 롤백해도 Prisma 가 모르는 컬럼이라 SELECT/INSERT 에서 그냥 빠진다.
-- 인덱스도 기존 동작에 영향 없음(읽기 경로만 빨라짐).
--
-- ⚠️ hiddenAt 은 작성자의 soft delete(isDeleted/deletedAt)와 **다른 축**이다.
--    · isDeleted — 작성자가 지움. 되돌리는 UI 없음.
--    · hiddenAt  — 운영자가 공개에서 내림. unhide 로 되돌린다(NULL 로 복귀).
--    둘을 한 컬럼으로 겸하면 "운영자가 내린 걸 작성자가 되살리는" 경로가 생겨 모더레이션이 무력해진다.

-- 다이어리 숨김 — 공개 노출 경로 전부에서 제외된다(작성자 본인 목록에는 배지와 함께 남는다).
ALTER TABLE "trips" ADD COLUMN "hiddenAt" TIMESTAMP(3);

-- 댓글 숨김 — 다이어리 상세의 댓글 목록에서 제외된다(Trip.commentCount 도 함께 감소시킨다).
ALTER TABLE "comments" ADD COLUMN "hiddenAt" TIMESTAMP(3);

-- 운영자 신고함(GET /reports?status=open) — reports 에 인덱스가 하나도 없어서 상태 필터가 seq scan 이었다.
-- 목록이 status 필터 + createdAt 정렬이라 복합으로 건다.
CREATE INDEX "reports_status_createdAt_idx" ON "reports"("status", "createdAt");
