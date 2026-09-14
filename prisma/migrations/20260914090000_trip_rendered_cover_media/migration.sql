-- 표지 렌더 썸네일(additive) — 프론트가 표지 꾸미기 결과를 스냅샷으로 올려 목록 카드가 합성 없이
-- 바로 그릴 수 있게 한다. coverMediaId(배경 원본)와 역할이 달라 별도 컬럼으로 둔다 — 한 필드로
-- 겸하면 편집기가 합성 결과 위에 스티커를 또 얹는 이중렌더가 난다.
--
-- nullable 컬럼 추가라 기존 행은 전부 NULL 로 남고(백필 불필요), 읽기 경로는 NULL 이면 기존
-- coverUrl 동작 그대로다. coverMediaId 와 동일하게 @relation 없는 스칼라 FK(§ B1 정책)라
-- 외래키 제약도 걸지 않는다.
ALTER TABLE "trips" ADD COLUMN "renderedCoverMediaId" BIGINT;
