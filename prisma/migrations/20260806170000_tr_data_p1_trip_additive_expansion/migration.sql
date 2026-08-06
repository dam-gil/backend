-- TR-DATA 여행기록 흡수 P1 — Trip/TripItem additive 확장(2026-08-06)
-- 여행기록 담당(trip-record-backend) TR-DATA-001/002/003 설계를 옵션 ③(additive 병합)으로 흡수.
-- 전부 nullable 또는 DEFAULT 있는 컬럼이라 기존 행 무해, feed/social/account purge 쿼리 무변경.

-- CreateEnum
CREATE TYPE "TripStatus" AS ENUM ('recording', 'editing', 'completed');

-- AlterEnum
-- ⚠️ Postgres 제약: 이 문(ALTER TYPE ... ADD VALUE)과 새 값을 쓰는 문은 같은 트랜잭션에서 실행 불가.
-- prisma migrate deploy 는 각 마이그레이션 파일을 통째로 한 트랜잭션에서 실행하지 않고 문 단위로
-- 적용하므로 안전(아래 다른 문들이 'friends' 값을 참조하지 않기도 함).
ALTER TYPE "Visibility" ADD VALUE 'friends';

-- AlterTable: trips (TR-DATA-001)
ALTER TABLE "trips" ADD COLUMN     "status" "TripStatus" NOT NULL DEFAULT 'recording',
ADD COLUMN     "startDate" DATE,
ADD COLUMN     "endDate" DATE,
ADD COLUMN     "isDeleted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "deletedAt" TIMESTAMP(3);

-- AlterTable: trip_items (TR-DATA-003)
ALTER TABLE "trip_items" ADD COLUMN     "order" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "isExcluded" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable: trip_regions (TR-DATA-002) — 신규 canonical Region(String id)에 정렬, Place.regionId와 동일 체계
CREATE TABLE "trip_regions" (
    "tripId" BIGINT NOT NULL,
    "regionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trip_regions_pkey" PRIMARY KEY ("tripId","regionId")
);

-- CreateIndex
CREATE INDEX "trip_regions_regionId_idx" ON "trip_regions"("regionId");

-- AddForeignKey
ALTER TABLE "trip_regions" ADD CONSTRAINT "trip_regions_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_regions" ADD CONSTRAINT "trip_regions_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
