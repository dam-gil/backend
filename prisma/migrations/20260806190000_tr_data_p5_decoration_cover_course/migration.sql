-- TR-DATA 여행기록 흡수 P5 — 표지 편집·장소별 꾸미기·일자별 코스(2026-08-06)
-- TR-BE-010: trips.coverMediaId(기존)는 재사용, 꾸미기 필드만 additive 추가.
-- TR-BE-011: trip_item_decorations — 원본 미디어(media 테이블)와 완전히 분리 저장, TripItem 무변경.
-- TR-BE-012: trip_daily_courses — 기록 추가/삭제/위치확정마다 전체 재계산(여행기록 담당 설계 그대로),
-- place 스냅샷은 PlaceCache 참조(P4와 동일 원칙, 여행기록 담당의 로컬 places 스텁 대신).
-- 전부 nullable/스칼라 FK만(B1 정책 — @relation 없음, cascade는 account purge에서 명시 처리).

-- AlterTable
ALTER TABLE "trips" ADD COLUMN     "coverStickerLayout" JSONB,
ADD COLUMN     "coverTitleFont" TEXT;

-- CreateTable
CREATE TABLE "trip_item_decorations" (
    "tripItemId" BIGINT NOT NULL,
    "textContent" TEXT,
    "font" TEXT,
    "stickerLayout" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trip_item_decorations_pkey" PRIMARY KEY ("tripItemId")
);

-- CreateTable
CREATE TABLE "trip_daily_courses" (
    "id" BIGSERIAL NOT NULL,
    "tripId" BIGINT NOT NULL,
    "dayNumber" INTEGER NOT NULL,
    "tripItemId" BIGINT,
    "placeContentId" TEXT,
    "placeNameSnapshot" TEXT,
    "visitOrder" INTEGER NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trip_daily_courses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "trip_daily_courses_tripId_dayNumber_visitOrder_idx" ON "trip_daily_courses"("tripId", "dayNumber", "visitOrder");

-- CreateIndex
CREATE INDEX "trip_daily_courses_tripId_placeContentId_idx" ON "trip_daily_courses"("tripId", "placeContentId");

