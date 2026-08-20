-- CreateEnum
CREATE TYPE "PlaceCoordinateStatus" AS ENUM ('UNKNOWN', 'VALID', 'MISSING_COORDINATE', 'ZERO_COORDINATE', 'OUT_OF_RANGE', 'SWAPPED_SUSPECTED');

-- AlterTable
ALTER TABLE "places" ADD COLUMN     "coordinateStatus" "PlaceCoordinateStatus" NOT NULL DEFAULT 'UNKNOWN',
ADD COLUMN     "isSearchable" BOOLEAN NOT NULL DEFAULT true;
