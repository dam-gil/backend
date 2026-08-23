-- AlterTable
ALTER TABLE "festivals" ADD COLUMN     "emdName" TEXT,
ADD COLUMN     "legalRegionCode" TEXT,
ADD COLUMN     "regionEnrichedAt" TIMESTAMP(3),
ADD COLUMN     "riName" TEXT;

-- AlterTable
ALTER TABLE "places" ADD COLUMN     "emdName" TEXT,
ADD COLUMN     "legalRegionCode" TEXT,
ADD COLUMN     "regionEnrichedAt" TIMESTAMP(3),
ADD COLUMN     "riName" TEXT;

-- CreateIndex
CREATE INDEX "festivals_regionId_emdName_idx" ON "festivals"("regionId", "emdName");

-- CreateIndex
CREATE INDEX "festivals_legalRegionCode_idx" ON "festivals"("legalRegionCode");

-- CreateIndex
CREATE INDEX "places_regionId_emdName_idx" ON "places"("regionId", "emdName");

-- CreateIndex
CREATE INDEX "places_legalRegionCode_idx" ON "places"("legalRegionCode");
