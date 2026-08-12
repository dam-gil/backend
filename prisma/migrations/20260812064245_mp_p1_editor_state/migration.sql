-- AlterTable
ALTER TABLE "media" ADD COLUMN     "cropData" JSONB;

-- CreateTable
CREATE TABLE "diary_editor_states" (
    "id" BIGSERIAL NOT NULL,
    "tripId" BIGINT NOT NULL,
    "dayNumber" INTEGER NOT NULL,
    "editorState" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "diary_editor_states_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "diary_editor_states_tripId_idx" ON "diary_editor_states"("tripId");

-- CreateIndex
CREATE UNIQUE INDEX "diary_editor_states_tripId_dayNumber_key" ON "diary_editor_states"("tripId", "dayNumber");
