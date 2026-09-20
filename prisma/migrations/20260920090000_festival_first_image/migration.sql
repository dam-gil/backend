-- AlterTable
-- additive nullable — 기존 행은 전부 NULL 로 시작하고, 값 채우기는 festivals:sync 백필이 맡는다.
ALTER TABLE "festivals" ADD COLUMN     "firstImage" TEXT;
