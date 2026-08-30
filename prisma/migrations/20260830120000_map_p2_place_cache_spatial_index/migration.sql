-- MAP-BE-003 흡수(P2) — place_cache bbox(영역) 조회용 공간 인덱스.
--
-- Prisma 스키마로는 표현식 인덱스(ST_MakePoint(...))를 선언할 수 없어서 수동 SQL 마이그레이션으로
-- 둔다(20260806160000_tr_data_enable_postgis 와 동일한 방식).
--
-- ⚠️ CONCURRENTLY 를 안 쓰는 이유: Prisma 마이그레이션은 각 파일을 트랜잭션으로 감싸는데
-- CREATE INDEX CONCURRENTLY 는 트랜잭션 안에서 실행할 수 없다. 운영 place_cache 가 442행
-- (2026-08-30 실측) 규모라 일반 CREATE INDEX 의 쓰기 락이 사실상 순간이라 그대로 간다.
-- 나중에 이 테이블이 수십만 행이 되면 그때는 별도 수동 절차(CONCURRENTLY)로 다시 만들 것.
--
-- ⚠️ PostGIS 가 없는 환경(PGlite 로컬 검증 등)에서도 마이그레이션이 실패하면 안 되므로 조건부로
-- 만든다 — PlaceCacheService.hasPostgis() 가 런타임에 같은 조건을 보고 JS/btree 폴백으로 분기하므로
-- 인덱스가 없어도 기능은 정상 동작한다(속도만 차이, 기존 findNearbyForRecordMatch 와 동일 원칙).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
    CREATE INDEX IF NOT EXISTS "place_cache_geog_gist_idx"
      ON "place_cache"
      USING GIST ((ST_SetSRID(ST_MakePoint("lng", "lat"), 4326)::geography))
      WHERE "lat" IS NOT NULL AND "lng" IS NOT NULL;
  END IF;
END
$$;

-- PostGIS 폴백 경로(순수 위/경도 범위 비교)용 btree — PostGIS 유무와 무관하게 항상 만든다.
CREATE INDEX IF NOT EXISTS "place_cache_lat_lng_idx"
  ON "place_cache" ("lat", "lng")
  WHERE "lat" IS NOT NULL AND "lng" IS NOT NULL;
