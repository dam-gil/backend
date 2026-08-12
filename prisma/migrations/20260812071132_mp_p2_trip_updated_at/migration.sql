-- AlterTable
-- 로컬 dev DB는 trips 가 비어있어 Prisma가 기본값 없이 생성했지만, 운영 trips 테이블엔 기존 행이
-- 있어 DEFAULT 없는 NOT NULL 컬럼 추가는 실패한다 — CURRENT_TIMESTAMP로 백필(기존 행은 "지금"을
-- 최초 updatedAt으로 간주, @updatedAt 필드를 나중에 추가할 때의 일반적인 처리와 동일).
ALTER TABLE "trips" ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
