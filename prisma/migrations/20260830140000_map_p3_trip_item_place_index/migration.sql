-- MAP-BE-008 흡수(P3) — 장소별 관련 다이어리 조회용 인덱스.
--
-- "이 장소를 방문한 다이어리"는 trip_items 를 placeContentId(자동매칭) / confirmedPlaceContentId
-- (사용자 확정) 두 컬럼으로 뒤지는데 둘 다 인덱스가 없어 지금은 풀스캔이다. 현재 규모에선 무해하지만
-- 장소 상세를 열 때마다 타는 경로라(diaryCount + 관련 다이어리 목록) 미리 깔아둔다.
--
-- 두 컬럼을 각각 인덱스로 만드는 이유: 조회가 `placeContentId = X OR confirmedPlaceContentId = X`
-- 형태라 복합 인덱스로는 OR 양쪽을 못 태운다(Postgres 가 두 인덱스를 BitmapOr 로 합침).
-- NULL 이 대부분인 컬럼이라 부분 인덱스로 크기를 줄인다.
--
-- P2 와 동일하게 CONCURRENTLY 는 안 쓴다(Prisma 가 마이그레이션을 트랜잭션으로 감싸서 불가).
-- trip_items 가 소량이라 락이 사실상 순간 — 대용량이 되면 그때 별도 수동 절차로 재생성할 것.
CREATE INDEX IF NOT EXISTS "trip_items_placeContentId_idx"
  ON "trip_items" ("placeContentId")
  WHERE "placeContentId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "trip_items_confirmedPlaceContentId_idx"
  ON "trip_items" ("confirmedPlaceContentId")
  WHERE "confirmedPlaceContentId" IS NOT NULL;
