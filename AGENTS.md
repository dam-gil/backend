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

## 현재 작업 컨텍스트 (2026-08-31 갱신) — 통합검색 스마트 라우팅 (신규)

이전 작업(지역 필터 트리 API, festivals/diaries regionId 필터, 강동구 데이터 정정)은 완료·머지·검증(Swagger)까지 끝남. 이번은 신규 엔드포인트 1건.

**요구사항**: 통합검색 화면 검색창에 입력하는 문자열의 스크립트(한글/영문)에 따라 결과 유형을 자동 분기한다.
- 입력에 **한글이 하나라도 포함**되면 → 지역 + 축제/행사 + 공개 다이어리 결과를 함께 반환.
- 한글이 없으면(영문/숫자 등) → 활성 사용자 닉네임 검색 결과만 반환.

**신규 엔드포인트**: `GET /search/unified?q=`

- `q`는 필수(trim 후 빈 문자열이면 400), maxLength 100 — 기존 `SearchQueryDto`와 같은 컨벤션으로 새 DTO(`UnifiedSearchQueryDto`) 작성.
- 판별: 정규식 `/[\uAC00-\uD7A3\u3131-\u318E]/`로 한글 포함 여부 체크 → 포함 시 `mode:'region'`, 미포함 시 `mode:'user'`.
- **각 결과 카테고리는 기존 로직을 그대로 재사용하고 새로 구현하지 않는다** (로직 중복·drift 방지):
  - `mode:'user'` → `SearchService.searchUsers({ q, page:1, pageSize:10 })` 그대로 호출.
  - `mode:'region'`의 지역 → `SearchService.searchRegions({ q, page:1, pageSize:5 })` 그대로 호출.
  - `mode:'region'`의 축제/행사 → `SearchService.searchFestivals({ q, page:1, pageSize:10 })` 그대로 호출(키워드 매칭 그대로 사용).
  - `mode:'region'`의 다이어리 → **이미 배포된 공개 다이어리 API(`PublicTripsController` → `TripsService.listPublic()`, `src/modules/trips/`)의 로직을 그대로 재사용한다.** `SearchService.searchDiaries()`(제목 contains 방식)를 다이어리 카테고리에 새로 쓰지 말 것 — `TripsService.listPublic({ regionId, limit: 10 })`을 직접 호출해서 presigned coverUrl 포함한 동일한 결과를 반환해야 두 화면(공개 다이어리 목록 화면 vs 통합검색)의 "공개 다이어리" 정의가 어긋나지 않는다.
    - 위 지역 검색(`searchRegions`) 결과 중 **상위 1건의 `regionId`**로 `listPublic({ regionId, limit: 10 })` 호출.
    - 만약 지역이 하나도 안 매칭되면(축제/행사명이나 일반 한글 키워드였던 경우) → 그때만 예외적으로 `SearchService.searchDiaries({ q, page:1, pageSize:10 })`(제목 keyword 검색, 기존 구현)로 폴백.
  - **모듈 배선 필요**: `TripsModule`이 현재 `TripsService`를 export하지 않음 → `trips.module.ts`에 `exports: [TripsService]` 추가하고, `search.module.ts`의 `imports`에 `TripsModule` 추가해서 `SearchService` 생성자에서 `TripsService` 주입받을 것. (순환 참조 없음 확인됨 — `TripsModule`이 참조하는 체인 어디에도 `SearchModule` 없음.)
- 응답 DTO(`UnifiedSearchResponseDto`) 형태(카테고리당 페이지네이션 없음 — 미리보기용 상위 N건):
  ```ts
  {
    query: string;
    mode: 'region' | 'user';
    regions?: RegionSearchItem[];    // mode='region'
    festivals?: FestivalSearchItem[]; // mode='region'
    diaries?: PublicTripListItem[];   // mode='region' — listPublic() 반환 타입 그대로
    users?: UserSearchItem[];         // mode='user'
  }
  ```
- 기존 `/search/regions`, `/search/festivals`, `/search/diaries`, `/search/users`, `/search/region-filters` 5개 엔드포인트는 그대로 유지(다른 화면에서 계속 사용 중). 이번 신규 엔드포인트는 "통합검색 화면" 검색창 전용 추가 엔드포인트.

**검증**: `scripts/verify-search.ts`에 케이스 추가(같은 파일, 같은 패턴) — 한글 쿼리 → `mode='region'` + regions/festivals/diaries 채워짐 확인(다이어리는 listPublic 경유이므로 비공개 Trip 미노출도 재확인), 영문 쿼리 → `mode='user'` + users만 확인, q 빈값 → 400 확인. `npm run search:verify`로 실행 후 `npm run build`(전체 타입체크)까지 반드시 실행 — `--transpile-only`는 타입체크를 건너뛴다(과거 TS2612 버그 재발 방지).

주의사항:

- 다이어리 노출은 `listPublic()`이 이미 `visibility='public' AND isDeleted=false`로 게이트하므로 그 로직을 신뢰하고 별도로 재구현하지 말 것(비공개 다이어리 노출 금지 원칙은 동일하게 유지됨).
- 사용자 검색은 `status='active' AND deletedAt IS NULL`만 노출 (탈퇴 tombstone 노출 금지) — 기존 `searchUsers()` 그대로 재사용하므로 자동 충족.
- 코스/추천 엔진(`courses`, `recommend` 모듈)은 명시적 요청 없이 수정하지 말 것.
