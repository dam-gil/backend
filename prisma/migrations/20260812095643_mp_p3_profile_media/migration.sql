-- CreateEnum
CREATE TYPE "MediaSourceType" AS ENUM ('trip_record', 'gallery_upload');

-- AlterTable
ALTER TABLE "media" ADD COLUMN     "sourceType" "MediaSourceType" NOT NULL DEFAULT 'trip_record',
ADD COLUMN     "tripId" BIGINT;

-- AlterTable
ALTER TABLE "trips" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "bio" TEXT;
