-- TR-DATA 여행기록 흡수 P6 — 멱등키(TR-BE-014)(2026-08-06)
-- trip_items.clientKey + unique(tripId, clientKey) — 동시 재시도 레이스 시 DB레벨 중복행 방지.
-- idempotency_keys — Idempotency-Key 헤더 기반 응답 캐시(여행기록 담당 설계 그대로).
-- 전부 nullable/신규 테이블, 기존 행 무해.

-- AlterTable
ALTER TABLE "trip_items" ADD COLUMN     "clientKey" TEXT;

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "idemKey" TEXT NOT NULL,
    "userId" BIGINT NOT NULL,
    "statusCode" INTEGER NOT NULL,
    "responseBody" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("idemKey")
);

-- CreateIndex
CREATE INDEX "idempotency_keys_userId_idx" ON "idempotency_keys"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "trip_items_tripId_clientKey_key" ON "trip_items"("tripId", "clientKey");

