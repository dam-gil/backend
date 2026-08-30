-- AlterTable
ALTER TABLE "behavior_logs" ADD COLUMN     "categoryCode" TEXT,
ADD COLUMN     "meta" JSONB,
ADD COLUMN     "regionId" INTEGER;
