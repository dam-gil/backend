-- 갭#19 해소 — canonical regions/region_aliases 인덱스 누락 드리프트 수정(2026-08-06)
--
-- PR #2(AI-DATA-001~004, 20260804230000)에서 legacy Region→TourRegion 개명 시 기존
-- regions_parentId_idx / region_aliases_regionId_idx 인덱스를 tour_regions_parentId_idx /
-- tour_region_aliases_regionId_idx 로 RENAME 했는데, 그 뒤에 새로 생긴 canonical
-- regions/region_aliases 테이블(schema.prisma의 @@index([parentId])/@@index([regionId]))에는
-- 대응하는 인덱스가 한 번도 실제로 생성되지 않았음(실측 확인: pg_indexes 조회 결과 regions엔
-- level 인덱스만, region_aliases엔 PK뿐 — 둘 다 정확히 이 인덱스만 없었음).
-- 기능 결함 아님(조회 성능만 영향) — 순수 인덱스 추가라 기존 데이터/쿼리 무해.
CREATE INDEX IF NOT EXISTS "regions_parentId_idx" ON "regions"("parentId");
CREATE INDEX IF NOT EXISTS "region_aliases_regionId_idx" ON "region_aliases"("regionId");
