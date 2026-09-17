-- 문의 운영자 답변(⑤') — 애플 재심사 대응. 전부 additive nullable + 인덱스라 백필이 없고
-- 구버전 코드로 롤백해도 Prisma 가 모르는 컬럼이라 SELECT/INSERT 에서 그냥 빠진다(파괴적 연산 0).
--
-- 설계: 1:1 단발 답변(안 a). 별도 InquiryReply 테이블(1:N 대화형)을 두지 않은 이유는
-- 요구가 "운영자 1회 답변"이고, listMyInquiries() 가 Prisma row 를 그대로 반환해서 컬럼만 늘리면
-- 사용자 응답에 자동으로 실리기 때문이다. 나중에 대화형이 필요해지면 adminReply 를 첫 reply row 로
-- 옮기는 additive 이관이 가능하다.

-- 운영자 답변 본문. NULL 이면 아직 미답변.
ALTER TABLE "inquiries" ADD COLUMN "adminReply" TEXT;
-- 답변 시각. 사용자 화면이 "답변 완료" 표시에 쓴다.
ALTER TABLE "inquiries" ADD COLUMN "repliedAt" TIMESTAMP(3);
-- 답변한 운영자 id(ADMIN_USER_IDS 중 누구인지) — 감사용으로 저장하되 사용자 응답에는 내보내지 않는다.
ALTER TABLE "inquiries" ADD COLUMN "repliedBy" BIGINT;

-- 운영자 문의함(GET /admin/inquiries?status=open) — inquiries 에 인덱스가 하나도 없어 상태 필터가
-- seq scan 이었다. reports 와 같은 이유·같은 모양(상태 필터 + 최신순 정렬)으로 건다.
CREATE INDEX "inquiries_status_createdAt_idx" ON "inquiries"("status", "createdAt");

-- 운영자 피드백함(GET /admin/feedbacks) — 최신순 정렬 전용. feedbacks 엔 userId 인덱스만 있었다.
CREATE INDEX "feedbacks_createdAt_idx" ON "feedbacks"("createdAt");
