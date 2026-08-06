-- AI-DATA-001/002/004 통합(2026-08-04) — 데이터 담당자(임동구) Region/Place 마스터 반입.
--
-- 우리 기존 TourAPI 기반 Region/RegionAlias(정수 id, COM-DATA-003)를 TourRegion/TourRegionAlias 로
-- 개명 — RENAME 만 함(DROP/재생성 아님, 데이터 100% 보존). 이렇게 이름을 비워야 데이터 담당자의
-- 새 Region/RegionAlias(문자열 id, 예: "sido:1")가 "regions"/"region_aliases" 테이블명을 그대로
-- 쓸 수 있음(앞으로 데이터 담당자 업데이트가 재-rename 없이 그대로 들어오게 하기 위한 선택 — 분석
-- 리포트 참고).
--
-- ⚠️ `prisma migrate dev` 로 이 변경을 자동 생성하면 아래 RENAME 대신 destructive ALTER TABLE 을
-- 만들어서(컬럼 DROP 후 재생성) 기존 TourRegion 데이터가 전부 날아간다 — 그래서 이 파일은 수동으로
-- 손봤음(RENAME 파트만 손댐, 나머지 CREATE TABLE/INDEX/FK 는 prisma migrate diff 원본 그대로).

-- ── 기존 테이블 개명(데이터 보존) ──────────────────────────
ALTER TABLE "regions" RENAME TO "tour_regions";
ALTER TABLE "region_aliases" RENAME TO "tour_region_aliases";

ALTER TABLE "tour_regions" RENAME CONSTRAINT "regions_pkey" TO "tour_regions_pkey";
ALTER TABLE "tour_region_aliases" RENAME CONSTRAINT "region_aliases_pkey" TO "tour_region_aliases_pkey";
ALTER INDEX "regions_parentId_idx" RENAME TO "tour_regions_parentId_idx";
ALTER INDEX "region_aliases_regionId_idx" RENAME TO "tour_region_aliases_regionId_idx";
ALTER INDEX "region_aliases_alias_key" RENAME TO "tour_region_aliases_alias_key";

-- CreateEnum
CREATE TYPE "RegionLevel" AS ENUM ('sido', 'sgg');

-- CreateEnum
CREATE TYPE "RegionSource" AS ENUM ('tour', 'kakao');

-- CreateEnum
CREATE TYPE "PlaceMatchType" AS ENUM ('PRIMARY', 'AUTO_MATCHED', 'MANUAL');

-- CreateEnum
CREATE TYPE "PlaceMergeCandidateStatus" AS ENUM ('NEEDS_REVIEW', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PlaceCategoryCode" AS ENUM ('ATTRACTION', 'CULTURE', 'FOOD', 'CAFE', 'ACTIVITY', 'SHOPPING', 'ACCOMMODATION', 'OTHER');

-- CreateEnum
CREATE TYPE "PlaceOptimizationRole" AS ENUM ('VISIT', 'MEAL', 'CAFE_BREAK', 'STAY_ANCHOR');

-- CreateEnum
CREATE TYPE "PlaceStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'UNKNOWN');

-- ── 신규 Region(문자열 id)/RegionAlias — AI-DATA-001 ──────────
-- CreateTable
CREATE TABLE "regions" (
    "id" TEXT NOT NULL,
    "level" "RegionLevel" NOT NULL,
    "name" TEXT NOT NULL,
    "parentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "regions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "region_aliases" (
    "alias" TEXT NOT NULL,
    "regionId" TEXT NOT NULL,

    CONSTRAINT "region_aliases_pkey" PRIMARY KEY ("alias")
);

-- CreateTable
CREATE TABLE "region_external_mappings" (
    "id" BIGSERIAL NOT NULL,
    "regionId" TEXT NOT NULL,
    "source" "RegionSource" NOT NULL,
    "externalCode" TEXT NOT NULL,
    "externalName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "region_external_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "region_adjacencies" (
    "regionId" TEXT NOT NULL,
    "adjacentRegionId" TEXT NOT NULL,
    "coldStartAllowed" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT,

    CONSTRAINT "region_adjacencies_pkey" PRIMARY KEY ("regionId","adjacentRegionId")
);

-- CreateTable
CREATE TABLE "places" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "addr1" TEXT,
    "jibunAddr" TEXT,
    "phone" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "regionId" TEXT,
    "image" TEXT,
    "status" "PlaceStatus" NOT NULL DEFAULT 'UNKNOWN',
    "contentHash" TEXT,
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    "categoryCode" "PlaceCategoryCode" NOT NULL,
    "subcategoryCode" TEXT,
    "optimizationRole" "PlaceOptimizationRole" NOT NULL DEFAULT 'VISIT',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "externalSource" "PlaceSource" NOT NULL,
    "externalPlaceId" TEXT NOT NULL,
    "sourceCategory" TEXT,
    "sourceSubcategory" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sourceUpdatedAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),

    CONSTRAINT "places_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "place_external_links" (
    "id" BIGSERIAL NOT NULL,
    "placeId" TEXT NOT NULL,
    "source" "PlaceSource" NOT NULL,
    "externalPlaceId" TEXT NOT NULL,
    "matchType" "PlaceMatchType" NOT NULL,
    "matchScore" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "place_external_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "place_merge_candidates" (
    "id" BIGSERIAL NOT NULL,
    "placeId" TEXT NOT NULL,
    "candidateSource" "PlaceSource" NOT NULL,
    "candidateExternalPlaceId" TEXT NOT NULL,
    "candidateSnapshot" JSONB NOT NULL,
    "matchScore" DOUBLE PRECISION NOT NULL,
    "status" "PlaceMergeCandidateStatus" NOT NULL DEFAULT 'NEEDS_REVIEW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "place_merge_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "place_merge_logs" (
    "id" BIGSERIAL NOT NULL,
    "targetPlaceId" TEXT NOT NULL,
    "mergedSource" "PlaceSource" NOT NULL,
    "mergedExternalPlaceId" TEXT NOT NULL,
    "previousPlaceId" TEXT,
    "matchScore" DOUBLE PRECISION,
    "matchType" "PlaceMatchType" NOT NULL,
    "mergedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "place_merge_logs_pkey" PRIMARY KEY ("id")
);

-- (tour_regions_parentId_idx / tour_region_aliases_regionId_idx / tour_region_aliases_alias_key
-- 는 위 RENAME 으로 이미 생김 — 여기서 다시 CREATE INDEX 하면 중복 에러)

-- CreateIndex
CREATE INDEX "region_external_mappings_regionId_idx" ON "region_external_mappings"("regionId");

-- CreateIndex
CREATE UNIQUE INDEX "region_external_mappings_source_externalCode_key" ON "region_external_mappings"("source", "externalCode");

-- CreateIndex
CREATE INDEX "region_adjacencies_adjacentRegionId_idx" ON "region_adjacencies"("adjacentRegionId");

-- CreateIndex
CREATE INDEX "places_categoryCode_idx" ON "places"("categoryCode");

-- CreateIndex
CREATE INDEX "places_regionId_idx" ON "places"("regionId");

-- CreateIndex
CREATE INDEX "places_status_idx" ON "places"("status");

-- CreateIndex
CREATE INDEX "places_needsReview_idx" ON "places"("needsReview");

-- CreateIndex
CREATE UNIQUE INDEX "places_externalSource_externalPlaceId_key" ON "places"("externalSource", "externalPlaceId");

-- CreateIndex
CREATE INDEX "place_external_links_placeId_idx" ON "place_external_links"("placeId");

-- CreateIndex
CREATE UNIQUE INDEX "place_external_links_source_externalPlaceId_key" ON "place_external_links"("source", "externalPlaceId");

-- CreateIndex
CREATE INDEX "place_merge_candidates_status_idx" ON "place_merge_candidates"("status");

-- CreateIndex
CREATE INDEX "place_merge_candidates_placeId_idx" ON "place_merge_candidates"("placeId");

-- CreateIndex
CREATE INDEX "place_merge_logs_targetPlaceId_idx" ON "place_merge_logs"("targetPlaceId");

-- CreateIndex
CREATE INDEX "regions_level_idx" ON "regions"("level");

-- AddForeignKey
ALTER TABLE "regions" ADD CONSTRAINT "regions_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "regions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "region_external_mappings" ADD CONSTRAINT "region_external_mappings_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "region_adjacencies" ADD CONSTRAINT "region_adjacencies_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "region_adjacencies" ADD CONSTRAINT "region_adjacencies_adjacentRegionId_fkey" FOREIGN KEY ("adjacentRegionId") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "region_aliases" ADD CONSTRAINT "region_aliases_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "places" ADD CONSTRAINT "places_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "regions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "place_external_links" ADD CONSTRAINT "place_external_links_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "places"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "place_merge_candidates" ADD CONSTRAINT "place_merge_candidates_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "places"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
