-- TR-DATA 여행기록 흡수 P4 — 자동매핑(placeContentId) vs 사용자확정 구분(2026-08-06)
-- TR-DATA-005 흡수 — 여행기록 담당 trip_record_location.confirmed_place_id / is_manually_edited 대응.
-- placeContentId(기존)는 그대로 "자동매핑 결과" 역할 유지, 이 두 컬럼은 사용자 확정 시에만 갱신.
-- nullable/DEFAULT 있는 additive 컬럼 — 기존 행 무해.

-- AlterTable
ALTER TABLE "trip_items" ADD COLUMN     "confirmedPlaceContentId" TEXT,
ADD COLUMN     "isManuallyEdited" BOOLEAN NOT NULL DEFAULT false;
