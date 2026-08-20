-- CreateTable
CREATE TABLE "festivals" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'TourAPI',
    "externalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "regionId" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "eventStartDate" DATE,
    "eventEndDate" DATE,
    "cat1" TEXT,
    "cat2" TEXT,
    "cat3" TEXT,
    "coordinateStatus" "PlaceCoordinateStatus" NOT NULL DEFAULT 'UNKNOWN',
    "isSearchable" BOOLEAN NOT NULL DEFAULT true,
    "excludeReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastSyncedAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),

    CONSTRAINT "festivals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "festivals_externalId_key" ON "festivals"("externalId");

-- CreateIndex
CREATE INDEX "festivals_regionId_isSearchable_idx" ON "festivals"("regionId", "isSearchable");

-- CreateIndex
CREATE INDEX "festivals_eventStartDate_eventEndDate_idx" ON "festivals"("eventStartDate", "eventEndDate");

-- CreateIndex
CREATE INDEX "festivals_coordinateStatus_idx" ON "festivals"("coordinateStatus");

-- AddForeignKey
ALTER TABLE "festivals" ADD CONSTRAINT "festivals_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "regions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
