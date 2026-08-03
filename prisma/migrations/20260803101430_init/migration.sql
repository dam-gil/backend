-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Visibility" AS ENUM ('private', 'public');

-- CreateEnum
CREATE TYPE "MediaKind" AS ENUM ('photo', 'video');

-- CreateEnum
CREATE TYPE "MediaStatus" AS ENUM ('pending', 'encoding', 'ready', 'failed');

-- CreateEnum
CREATE TYPE "PlaceSource" AS ENUM ('tour', 'kakao');

-- CreateTable
CREATE TABLE "users" (
    "id" BIGSERIAL NOT NULL,
    "email" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "passwordHash" TEXT,
    "provider" TEXT NOT NULL DEFAULT 'local',
    "providerId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_agreements" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT NOT NULL,
    "docType" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "agreed" BOOLEAN NOT NULL,
    "agreedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_agreements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_profiles" (
    "userId" BIGINT NOT NULL,
    "travelStyles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "wishAreas" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "companion" TEXT,
    "transport" TEXT,
    "budget" TEXT,
    "interests" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_profiles_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "trips" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT NOT NULL,
    "title" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "visibility" "Visibility" NOT NULL DEFAULT 'private',
    "areaCode" INTEGER,
    "coverMediaId" BIGINT,
    "publishedAt" TIMESTAMP(3),
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_items" (
    "id" BIGSERIAL NOT NULL,
    "tripId" BIGINT NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "note" TEXT,
    "placeContentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trip_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media" (
    "id" BIGSERIAL NOT NULL,
    "tripItemId" BIGINT,
    "ownerId" BIGINT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mime" TEXT,
    "thumbKey" TEXT,
    "durationSec" INTEGER,
    "bytes" BIGINT,
    "status" "MediaStatus" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "place_cache" (
    "contentId" TEXT NOT NULL,
    "source" "PlaceSource" NOT NULL DEFAULT 'tour',
    "contentTypeId" TEXT,
    "title" TEXT,
    "addr1" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "cat1" TEXT,
    "cat2" TEXT,
    "cat3" TEXT,
    "firstImage" TEXT,
    "overview" TEXT,
    "intro" JSONB,
    "images" JSONB,
    "regionId" INTEGER,
    "placeType" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "place_cache_pkey" PRIMARY KEY ("contentId")
);

-- CreateTable
CREATE TABLE "courses" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT NOT NULL,
    "targetArea" INTEGER NOT NULL,
    "transport" TEXT NOT NULL,
    "days" INTEGER NOT NULL DEFAULT 1,
    "items" JSONB NOT NULL,
    "notice" TEXT,
    "algoVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_events" (
    "id" BIGSERIAL NOT NULL,
    "courseId" BIGINT NOT NULL,
    "userId" BIGINT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "course_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "region_profiles" (
    "areaCode" INTEGER NOT NULL,
    "coastal" BOOLEAN NOT NULL DEFAULT false,
    "urbanity" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "categoryDist" JSONB NOT NULL,
    "scale" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "transportHint" TEXT NOT NULL DEFAULT 'both',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "region_profiles_pkey" PRIMARY KEY ("areaCode")
);

-- CreateTable
CREATE TABLE "region_similarity_overrides" (
    "fromArea" INTEGER NOT NULL,
    "toArea" INTEGER NOT NULL,
    "note" TEXT,

    CONSTRAINT "region_similarity_overrides_pkey" PRIMARY KEY ("fromArea","toArea")
);

-- CreateTable
CREATE TABLE "regions" (
    "id" INTEGER NOT NULL,
    "level" TEXT NOT NULL,
    "parentId" INTEGER,
    "sidoName" TEXT NOT NULL,
    "sigunguName" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "tourApiAreaCode" INTEGER NOT NULL,
    "tourApiSigunguCode" INTEGER,

    CONSTRAINT "regions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "region_aliases" (
    "id" BIGSERIAL NOT NULL,
    "alias" TEXT NOT NULL,
    "regionId" INTEGER NOT NULL,
    "aliasType" TEXT NOT NULL,
    "note" TEXT,

    CONSTRAINT "region_aliases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "likes" (
    "userId" BIGINT NOT NULL,
    "tripId" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "likes_pkey" PRIMARY KEY ("userId","tripId")
);

-- CreateTable
CREATE TABLE "comments" (
    "id" BIGSERIAL NOT NULL,
    "tripId" BIGINT NOT NULL,
    "userId" BIGINT,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saved_places" (
    "userId" BIGINT NOT NULL,
    "contentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_places_pkey" PRIMARY KEY ("userId","contentId")
);

-- CreateTable
CREATE TABLE "blocks" (
    "blockerId" BIGINT NOT NULL,
    "blockedId" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blocks_pkey" PRIMARY KEY ("blockerId","blockedId")
);

-- CreateTable
CREATE TABLE "reports" (
    "id" BIGSERIAL NOT NULL,
    "reporterId" BIGINT,
    "targetType" TEXT NOT NULL,
    "targetId" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inquiries" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT,
    "kind" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inquiries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "behavior_logs" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT,
    "action" TEXT NOT NULL,
    "contentId" TEXT,
    "weight" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "behavior_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "external_api_daily_stats" (
    "id" BIGSERIAL NOT NULL,
    "service" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "callCount" INTEGER NOT NULL DEFAULT 0,
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "external_api_daily_stats_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_provider_providerId_key" ON "users"("provider", "providerId");

-- CreateIndex
CREATE INDEX "user_agreements_userId_docType_idx" ON "user_agreements"("userId", "docType");

-- CreateIndex
CREATE INDEX "trips_userId_startedAt_idx" ON "trips"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "trips_visibility_publishedAt_idx" ON "trips"("visibility", "publishedAt");

-- CreateIndex
CREATE INDEX "trip_items_tripId_capturedAt_idx" ON "trip_items"("tripId", "capturedAt");

-- CreateIndex
CREATE INDEX "place_cache_contentTypeId_cat2_idx" ON "place_cache"("contentTypeId", "cat2");

-- CreateIndex
CREATE INDEX "place_cache_regionId_idx" ON "place_cache"("regionId");

-- CreateIndex
CREATE INDEX "courses_userId_createdAt_idx" ON "courses"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "course_events_courseId_type_idx" ON "course_events"("courseId", "type");

-- CreateIndex
CREATE INDEX "regions_parentId_idx" ON "regions"("parentId");

-- CreateIndex
CREATE INDEX "region_aliases_regionId_idx" ON "region_aliases"("regionId");

-- CreateIndex
CREATE UNIQUE INDEX "region_aliases_alias_key" ON "region_aliases"("alias");

-- CreateIndex
CREATE INDEX "comments_tripId_createdAt_idx" ON "comments"("tripId", "createdAt");

-- CreateIndex
CREATE INDEX "behavior_logs_userId_createdAt_idx" ON "behavior_logs"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "external_api_daily_stats_service_date_key" ON "external_api_daily_stats"("service", "date");

