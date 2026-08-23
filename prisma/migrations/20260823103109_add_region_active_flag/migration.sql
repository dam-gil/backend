-- AlterTable
ALTER TABLE "regions" ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE INDEX "regions_level_isActive_idx" ON "regions"("level", "isActive");
