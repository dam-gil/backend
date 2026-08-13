-- CreateEnum
CREATE TYPE "FeedbackType" AS ENUM ('service_opinion', 'feature_request', 'bug_report', 'other');

-- CreateEnum
CREATE TYPE "ServiceDocumentType" AS ENUM ('guide', 'terms', 'privacy_policy');

-- CreateTable
CREATE TABLE "feedbacks" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT NOT NULL,
    "type" "FeedbackType" NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feedbacks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_documents" (
    "id" BIGSERIAL NOT NULL,
    "documentType" "ServiceDocumentType" NOT NULL,
    "version" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "feedbacks_userId_idx" ON "feedbacks"("userId");

-- CreateIndex
CREATE INDEX "service_documents_documentType_isActive_idx" ON "service_documents"("documentType", "isActive");
