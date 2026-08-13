-- CreateEnum
CREATE TYPE "AccountDeletionStatus" AS ENUM ('processing', 'completed', 'failed');

-- CreateTable
CREATE TABLE "account_deletion_jobs" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT NOT NULL,
    "status" "AccountDeletionStatus" NOT NULL DEFAULT 'processing',
    "targets" JSONB NOT NULL,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "account_deletion_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "account_deletion_jobs_userId_idx" ON "account_deletion_jobs"("userId");
