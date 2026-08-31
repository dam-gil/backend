# AGENTS.md — 담길(Damgil) 백엔드 작업 지침

이 파일은 이 리포에서 작업하는 AI 코딩 에이전트(Codex 등)를 위한 지침이다.
정본 문서는 `docs/`에 있다 — **완료/미완료의 단일 진실 소스는 `docs/00_STATUS.md`**, 컨벤션 상세는 `docs/10_BACKEND_GUIDE.md`, 남은 작업은 `docs/07_NEXT_STEPS.md`. 이 요약과 docs가 충돌하면 docs가 우선한다.

## 스택 / 로컬 실행

- Node 24 · NestJS 11 · Prisma 6 · PostgreSQL(운영, PostGIS 예정) / **PGlite(로컬 — PostGIS 없음)** · Redis 선택(없으면 graceful 비활성) · BullMQ.
- 로컬 기동: 별도 터미널로 `node scripts/dev-db.mjs`(:5432) + `node scripts/dev-s3.mjs`(:9000) → `npm run db:push`(최초 1회) → `npm run start:dev`(:3100) → `GET /health`, Swagger `http://localhost:3100/docs`.

## 절대 규칙 (실제 사고 이력 기반)

1. **마이그레이션에서 destructive DROP 금지.** 기존 테이블 개명도 `ALTER TABLE RENAME`으로 데이터를 보존해 처리해온 리포다(Region→TourRegion 개명 사례). `prisma migrate dev`가 생성한 SQL은 실행 전 사람이 리뷰한다.
2. **`userId`(또는 사용자 소유 리소스 id)를 참조하는 테이블을 새로 만들면**, 반드시 `AccountService.deleteAccount()`의 purge에 자식→부모 순서로 추가하고 orphan 0건 verify 케이스를 함께 추가한다. (Course/CourseEvent/BehaviorLog 누락이 실제 버그였음.)
3. **Prisma `@relation` cascade는 쓰지 않는 컨벤션.** 스칼라 FK만 두고 삭제는 코드에서 수동 처리.
4. **좌표·민감정보 로깅은 반드시 마스킹 헬퍼(`maskSensitiveParams()`, 좌표 소수점 2자리 절삭)를 거친다.** 새 로깅 지점마다 적용 확인.
5. **공간 쿼리는 capability 분기(`hasPostgis()`)로 작성:** 운영 `ST_DWithin` / 로컬 JS haversine 폴백. 로컬 PGlite에는 PostGIS가 없다 — `npm run trips:verify`가 58/59로 나오는 1건은 PostGIS 실환경 조건부 케이스로 **알려진 정상 상태**이니 고치려 들지 말 것.
6. **외부 API(TourAPI/카카오 등) 호출은 best-effort 격리:** 실패해도 메인 흐름을 끊지 않고 try/catch + 로그 후 계속.
7. **비용 유발 라우트**(코스/추천/외부 API 묶음)에는 EXPENSIVE 레이트리밋 tier 적용.
8. **키/시크릿은 `.env`로만.** 코드·문서·커밋에 하드코딩 금지.

## 완료 기준

- 관련 `npm run *:verify` 통과가 완료 조건 (`regions:verify`, `places:verify`, `placemaster:verify`, `map:verify`, `festival:verify`, `trips:verify` 등 — package.json scripts 참고). 새 기능에는 같은 스타일의 verify 케이스를 추가한다.
- 커밋은 작업 단위로 작게. `package-lock.json`의 불필요한 변경은 커밋하지 않는다.
- 작업 완료 후 `docs/00_STATUS.md` 갱신은 사람이 확인하고 반영한다.

## 현재 작업 컨텍스트 (2026-08-31 기준) — 검색 화면 백엔드 보강

담당(임동구)의 현재 작업 2건. 관련 코드는 `src/modules/search/`(검색 4종: regions/festivals/users/diaries)와 `Region` 모델(level=sido/sgg, parentId 트리).

1. **지역 상세 검색 필터용 전국 지역 목록 API** — 현재는 키워드 검색(`GET /search/regions?q=`)만 있음. 필터 UI가 쓸 "전체 시·도 → 하위 시·군·구" 트리 반환 엔드포인트를 신설하고, 전국 Region 데이터를 적재(`npm run region:preprocess`)한다.
2. **통합검색 보강** — `searchDiaries`가 제목 contains 검색만 지원해 지역 검색 시 다이어리가 안 뜸. `regionId` 필터(TripRegion 조인)를 추가하고, festivals/diaries 모두 q 없이 regionId만으로도 조회 가능하게 한다(q 또는 regionId 중 최소 하나 필수). `/search/users`는 구현이 이미 있으므로 동작 검증이 우선.

주의사항:

- 다이어리 검색·조회는 어떤 경로로든 `visibility='public' AND isDeleted=false AND publishedAt NOT NULL` 조건을 우회하면 안 된다 (비공개 다이어리 노출 금지).
- 사용자 검색은 `status='active' AND deletedAt IS NULL`만 노출 (탈퇴 tombstone 노출 금지).
- 코스/추천 엔진(`courses`, `recommend` 모듈)은 명시적 요청 없이 수정하지 말 것.
- (참고) `docs/00_STATUS.md`에 `preprocess-regions.ts` 시·도 축약형 매칭 버그(별칭·인접관계 일부 유실)가 기록돼 있음 — 이번 범위는 아니지만 전국 적재 결과에 영향 줄 수 있으니 인지할 것.
