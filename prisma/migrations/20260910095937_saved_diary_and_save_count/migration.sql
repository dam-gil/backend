-- AlterTable
ALTER TABLE "trips" ADD COLUMN     "saveCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "saved_diaries" (
    "userId" BIGINT NOT NULL,
    "tripId" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_diaries_pkey" PRIMARY KEY ("userId","tripId")
);

-- CreateIndex
CREATE INDEX "saved_diaries_tripId_idx" ON "saved_diaries"("tripId");
