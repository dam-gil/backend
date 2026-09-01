# Damgil 백엔드 — 기여 가이드

> 대상: 이 백엔드를 새로 맡거나 함께 개발하는 사람. **컨벤션·함정·아키텍처·배포 주의사항**을
> 모아둔 문서 — 코드를 고치기 전에 한 번 읽고, 이후엔 필요한 절만 참고. 전부 실제 코드/설정 파일
> 근거로 작성했고, 파일·함수·상수명은 지금 코드 그대로다(추측 없음). 코드가 바뀌면 이 문서도
> 같이 갱신할 것.

---

## 1. 아키텍처 개요

**스택**: NestJS 11 · Prisma 6 (`@prisma/client`) · PostgreSQL + PostGIS · Redis (`ioredis`) ·
BullMQ 5 · JWT 인증(`@nestjs/jwt`).

**인프라**: AWS EC2 단일 인스턴스(t4g.small, **arm64**, ap-northeast-2) · `docker-compose.prod.yml`
(app + db + redis 3개 컨테이너) · Caddy 리버스 프록시 + Let's Encrypt 자동 HTTPS · 도메인은
DuckDNS(`dam-gil.duckdns.org`). 상시 스테이징 서버는 없음 — `docker-compose.staging.yml`은
필요할 때만 띄웠다 내리는 배포 검증용 프로파일(자세한 배경은 §2-1 아래).

**모듈 맵**(`src/modules/`):

| 모듈 | 역할 |
| --- | --- |
| `auth` | 이메일/카카오 로그인, JWT 발급/갱신 |
| `users` | 프로필, 약관 동의 |
| `media` | S3 presigned 업로드/조회, 인코딩(ffmpeg), 정리(cleanup) |
| `trips` | 여행기록(다이어리) CRUD, 공개 공유, 표지/꾸미기/일자별 코스 |
| `courses` | 코스 생성 추천 엔진 |
| `recommend` | 실시간 추천 |
| `places` | TourAPI/카카오 장소 캐시(`PlaceCache`) + Place Master(`PlaceMasterService`) |
| `regions` | 지역 정규화(레거시 `TourRegion` vs 신규 canonical `Region`, §6 참고) |
| `feed` / `social` | 피드, 좋아요/댓글, 차단 |
| `moderation` | 신고, 계정 삭제(`AccountService`) |

공통 인프라는 `src/common/`(로깅/인증가드/캐시/throttling/필터), 외부 연동은
`src/integrations/`(`s3`, `tour-api`, `kakao-local`).

**기존 문서** (더 자세한 배경은 여기서):
- 아키텍처/설계 상세: [`04_BACKEND_DESIGN.md`](./04_BACKEND_DESIGN.md)
- 현재 완료/미완료 상태(단일 진실 소스): [`00_STATUS.md`](./00_STATUS.md)
- 배포 인프라: [`08_DEPLOYMENT.md`](./08_DEPLOYMENT.md)
- 운영 배포 절차서(실행 전 리허설 포함): [`09_PROD_DEPLOY_RUNBOOK.md`](./09_PROD_DEPLOY_RUNBOOK.md)
  ⚠️ 작성일 기준 `docs/prod-deploy-runbook` 브랜치에만 있고 아직 `main`에 머지 안 됨 — 링크가 깨져
  있으면 그 브랜치를 먼저 머지할 것.

---

## 2. 필수 컨벤션 (반드시 지킬 것 — 실제로 버그 냈던 것들)

### 2-1. 새 테이블/모델 추가 시 계정삭제 purge에 반드시 포함

**과거 실제 사고**: `Course`/`CourseEvent`/`BehaviorLog`가 계정삭제 로직에서 누락돼 있었고,
TR-DATA 흡수 때도 신규 테이블(`trip_daily_courses`/`trip_item_decorations`/`idempotency_keys`)을
빼먹으면 똑같은 일이 반복될 뻔했다(둘 다 실제로 겪고 고침).

**위치**: `src/modules/moderation/account.service.ts`의 `AccountService.deleteAccount()`.
- S3 미디어는 트랜잭션 밖에서 먼저 하드삭제(`this.s3.deletePrefixAllVersions('media/${userId}/')`,
  §2-8 참고) — 실패해도 로그만 남기고 DB purge는 계속 진행.
- DB 쪽은 `ops: any[]` 배열에 삭제/de-link 작업을 쌓아서 마지막에 `this.prisma.$transaction(ops)`
  로 한 번에 커밋.
- 이 스키마는 `@relation` cascade를 안 쓰는 정책(§3-2)이라, **새 테이블에 `userId`나 `tripId`
  같은 스칼라 FK를 추가하면 여기 명시적으로 등록 안 하는 한 계정삭제 후 orphan이 남는다.**

**체크리스트(새 모델 추가 시)**:
1. 그 테이블이 `userId`(또는 사용자 소유 리소스의 id)를 참조하는가?
2. 참조한다면 `deleteAccount()`의 `ops` 배열에 `this.prisma.<모델>.deleteMany({ where: {...} })`
   추가(순서 주의 — 자식 테이블을 부모보다 먼저, 예: `tripItemDecoration`을 `tripItem`보다 먼저).
3. `npm run trips:verify`(또는 관련 verify 스크립트)에 계정삭제 후 orphan 0건 확인 케이스 추가.

### 2-2. 에러 포맷

표준 응답: `{ "error": { "code": "...", "message": "...", "detail": null } }`
(`docs/04_BACKEND_DESIGN.md §7` 참고).

- 필터 위치: `src/common/filters/all-exceptions.filter.ts`의 `AllExceptionsFilter`(전역
  `@Catch()`) — `src/app.module.ts`에서 `{ provide: APP_FILTER, useClass: AllExceptionsFilter }`
  로 전역 등록.
- `HttpException`을 던질 때 `{ code, message, detail }` 형태의 객체를 넘기면 그대로 응답에 실림
  (예: `throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' })`).
- Prisma 에러도 여기서 표준 코드로 변환됨 — `P2002`→`CONFLICT`, `P2025`→`NOT_FOUND`,
  `PrismaClientInitializationError`→`DB_UNAVAILABLE`.
- 모든 예외는 `logStructured()`로 구조화 로그도 같이 남음(4xx는 `warn`, 5xx는 `error`) —
  `requestId`로 접근 로그와 상관관계 추적 가능.

### 2-3. 좌표/민감정보 로그 마스킹

**위치**: `src/common/logging/log-format.ts`.

- `maskSensitiveParams(params)` — 외부 API 호출 파라미터 등을 로그에 남기기 전에 거치는 필수
  헬퍼. 두 가지를 처리:
  - 민감키(`SENSITIVE_KEY_PATTERN` — token/secret/password/api_key/authorization/cookie 등
    이름에 포함되면) → `'***'`로 완전 마스킹.
  - 좌표키(`COORDINATE_KEY_NAMES` = `lat,lng,latitude,longitude,x,y,mapx,mapy`, **전체 키 이름
    정확 일치**만 — 부분일치로 잡으면 `max`/`day` 같은 무관한 키가 오탐됨) → 소수점 2자리로
    절삭한 **사본**만 마스킹(원본 파라미터는 API 호출용으로 무변경 유지).
- `summarizeErrorDetail(text, maxLen=300)` — 외부 API 에러 응답 본문처럼 자유 텍스트를 로그에
  남길 때, 정규식으로 `serviceKey`/`token`/좌표 값을 마스킹 + 길이 제한.
- **새로 좌표나 민감정보를 다루는 로그를 추가할 때마다 이 두 헬퍼를 거칠 것** — 원본 정밀좌표나
  시크릿이 로그에 그대로 남으면 안 됨(과거 실측 검증: EC2 로그 전체 grep으로 원본 정밀좌표 0건
  확인한 게 이 패턴 덕분).

### 2-4. 소유권 검사

패턴: 리소스를 조회할 때 `where` 절에 소유자 조건을 같이 걸어서, 존재는 하지만 남의 것이면
**404**로(403이 아니라 — 존재 자체를 노출하지 않기 위함).

예시 — `src/modules/trips/trips.service.ts`의 `ownedTrip()`:
```ts
private async ownedTrip(userId: bigint, tripId: bigint) {
  const trip = await this.prisma.trip.findFirst({ where: { id: tripId, userId, isDeleted: false } });
  if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });
  return trip;
}
```
모든 `trips.service.ts`의 소유자 전용 메서드가 이걸 먼저 호출한다.

**비소유자에게 조건부로 열어주는 경우**(공개 다이어리 미디어 등)는 `media.service.ts`의
`MediaService.get()` + `resolveTripForMedia()` 참고 — 소유자면 무조건 허용, 아니면 그 미디어가
속한 Trip이 `visibility === 'public' && !isDeleted`일 때만 허용(§2-8에서 더 자세히).

### 2-5. Rate limit

**위치**: `src/common/throttling/throttle.config.ts`(상수) + `app-throttler.guard.ts`
(`AppThrottlerGuard`, 전역 `APP_GUARD`로 등록, `src/app.module.ts`).

- 2개 tier: `burst`(`BURST_LIMIT=5` / `BURST_TTL_MS=2_000`, 연타 차단) ·
  `default`(`DEFAULT_LIMIT=60` / `DEFAULT_TTL_MS=60_000`, 분당 기본 한도).
- 비용 유발 엔드포인트(코스 생성/재생성, 추천)는 더 빡빡한 별도 상수:
  `EXPENSIVE_LIMIT=15`/`EXPENSIVE_TTL_MS=60_000`, `EXPENSIVE_BURST_LIMIT=3`/`EXPENSIVE_BURST_TTL_MS=2_000`
  — 라우트에서 `@Throttle({...})`로 오버라이드(예: `recommend.controller.ts`, `courses.controller.ts`).
- 인증 엔드포인트는 `AUTH_BURST_LIMIT=10`/`AUTH_BURST_TTL_MS=2_000`로 burst만 완화
  (`auth.controller.ts`의 `@Throttle({ burst: {...} })`).
- 숫자는 **전부 `throttle.config.ts`에서만** 조정 — 라우트 코드에 하드코딩 금지.
- 인증 사용자는 `userId` 기준, 비인증은 IP 기준으로 독립 카운터(`AppThrottlerGuard.getTracker()`
  — JWT를 서명검증 없이 decode만 해서 sub 추출, 실제 인가는 `JwtAuthGuard`가 별도 처리하므로
  안전).

**⚠️ `@SkipThrottle()` 함정**: 인자 없이 쓰면 **`default` tier만 스킵되고 `burst`는 그대로 걸림**
(라이브러리 기본값) — 헬스체크처럼 완전히 예외 처리하고 싶으면 **반드시 두 tier 이름을 전부
명시**: `@SkipThrottle({ default: true, burst: true })` (`src/health/health.controller.ts`
실제 사용례, 주석에 이 함정이 그대로 적혀 있음). 이걸 빼먹으면 헬스체크가 5번째 요청부터
429를 받는다(실제로 겪은 버그).

### 2-6. best-effort 격리

보조 작업(핵심 경로가 아닌 것)은 실패해도 메인 흐름을 절대 깨면 안 됨 — `try/catch` + 로그만
남기고, 반환값은 호출부에서 안 씀.

예시 1 — `courses.service.ts`의 Place Master 연결(코스 생성 자체와 무관):
```ts
try {
  // ... normalizeKakaoPlace/normalizeTourPlace 변환 후
  await this.placeMaster.ensurePlaces(normalized);
} catch (e) {
  this.logger.warn(`Place Master 연결 실패(무시, 코스 생성은 계속): ${(e as Error).message}`);
}
```

예시 2 — `media.processor.ts`의 인코딩 실패 처리(`fail()` 헬퍼) — 인코딩이 실패해도 원본 업로드/
조회 자체는 영향 없고 `status='failed'`로만 기록:
```ts
private async fail(mediaId: bigint, reason: string) {
  this.logger.warn(`media ${mediaId} failed: ${reason}`);
  await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'failed' } }).catch(() => undefined);
}
```
`MediaProcessor.process()`는 어떤 예외도 밖으로 던지지 않고 전부 이 `fail()`로 수렴시킨다.

### 2-7. 소프트삭제 vs 완전삭제

| 대상 | 방식 | 필드/메서드 |
| --- | --- | --- |
| 여행(다이어리) | **소프트 삭제** | `Trip.isDeleted`/`deletedAt` — `TripsService.remove()`가 설정. 삭제 즉시 `ownedTrip()`이 항상 404를 내서 **소유자 본인에게도** 접근 불가가 됨. 기록(TripItem)은 안 지움. |
| 계정 | **완전 삭제**(purge) | `AccountService.deleteAccount()` — DB 행 삭제 + S3 미디어 전 버전 하드삭제(§2-1/§2-8). |

**필터 적용 규칙**: `isDeleted:false` 조건을 걸어야 하는 곳 —
- `feed.service.ts`의 `me()`/`publicFeed()` (`isDeleted: false`)
- `trips.service.ts`의 `listPublic()`/`getPublic()` (`visibility:'public', isDeleted:false`
  — presign보다 **먼저** 이 조건으로 걸러서, 소프트삭제된 다이어리의 미디어가 공개 URL로
  새 나갈 길이 원천 차단됨)
- `list()`(내 여행 목록)도 동일

새 조회 경로를 추가할 때 이 조건을 빠뜨리면 삭제된 다이어리가 다시 노출된다.

### 2-8. S3 미디어 접근제어

**핵심 원칙**: presigned URL은 발급 이후엔 그 자체로 베어러 토큰(URL을 쥔 누구나 만료 전까지
접근 가능) — 그래서 접근제어는 **URL을 발급하는 시점**의 권한 검사 + **짧은 TTL**로 유출 창을
줄이는 것으로 한다.

- **서비스**: `src/integrations/s3/s3.service.ts`의 `S3Service` —
  `presignGet(key, expiresIn, cacheControl?)`이 presigned GET을 발급.
- **발급 시점 권한검사 위치**: `src/modules/media/media.service.ts`의 `MediaService.get()`.
  소유자(`media.ownerId === userId`)는 항상 허용. 비소유자는 `resolveTripForMedia()`로 그
  미디어가 속한 Trip을 찾아 `visibility==='public' && !isDeleted`일 때만 허용, 아니면 403
  (`friends`는 아직 로직이 없어 소유자 외엔 private과 동일 취급).
  - 미디어→Trip 역참조가 **두 갈래**임에 주의: `Media.tripItemId → TripItem.tripId`(일반 기록)
    또는 `Trip.coverMediaId === media.id`(`setCover()`로 `tripItemId` 없이 직접 지정되는 표지) —
    `resolveTripForMedia()`가 둘 다 확인한다. 하나만 보면 표지 또는 일반 기록 중 한쪽이 정당한
    공개 열람에도 403 나는 회귀가 생김.
- **TTL 상수**: `src/modules/media/media.constants.ts`
  - `S3_PRESIGN_TTL_SECONDS = 300`(5분) — 비공개 미디어. `PRIVATE_MEDIA_CACHE_CONTROL =
    'private, max-age=300, immutable'`(공유 캐시 금지).
  - `PUBLIC_S3_PRESIGN_TTL_SECONDS = 3600`(1시간) — 이미 공개된 콘텐츠라 길게 둬도 유출 아님.
    `PUBLIC_MEDIA_CACHE_CONTROL = 'public, max-age=3600, immutable'`.
  - 소유자 분기는 **추가 쿼리 없이** 항상 비공개 값 고정(본인 소유의 public 다이어리 미디어여도
    확인 안 하고 비공개값 — 미확인 콘텐츠를 공개로 내보내는 쪽보다 안전한 방향).
- **새 presignGet 호출부를 추가할 때**: TTL/Cache-Control을 반드시 이 상수에서 가져다 쓸 것
  (하드코딩 금지), 그리고 어떤 경로도 권한검사 없이 URL을 반환하지 않게 할 것.

---

## 3. Prisma·마이그레이션 규칙

### 3-1. destructive DROP 금지

데이터 보존이 필요한 리네임/구조변경은 `ALTER TABLE ... RENAME`으로 — `prisma migrate dev`가
자동 생성하는 마이그레이션은 종종 `DROP`+재생성으로 만들어버리는데, 실 데이터가 있는 테이블에
그대로 적용하면 안 됨.

**실제 사례** — `20260804230000_ai_data_001_004_region_place_master/migration.sql`
(레거시 `Region`/`RegionAlias`를 `TourRegion`/`TourRegionAlias`로 개명, 신규 canonical
`Region`/`RegionAlias`와 이름이 겹쳐서 필요했던 변경):
```sql
-- ⚠️ `prisma migrate dev` 로 이 변경을 자동 생성하면 아래 RENAME 대신 destructive ALTER TABLE 을
-- 만들어서(컬럼 DROP 후 재생성) 기존 TourRegion 데이터가 전부 날아간다 — 그래서 이 파일은 수동으로
-- 손봤음(RENAME 파트만 손댐, 나머지 CREATE TABLE/INDEX/FK 는 prisma migrate diff 원본 그대로).
ALTER TABLE "regions" RENAME TO "tour_regions";
ALTER TABLE "region_aliases" RENAME TO "tour_region_aliases";
ALTER TABLE "tour_regions" RENAME CONSTRAINT "regions_pkey" TO "tour_regions_pkey";
ALTER INDEX "regions_parentId_idx" RENAME TO "tour_regions_parentId_idx";
```
**교훈**: `migrate dev`가 생성한 SQL을 실행 전에 항상 읽어볼 것 — 리네임/구조변경이 섞인 스키마
변경이면 특히.

### 3-2. 스칼라 FK 정책

이 스키마는 `@relation`(DB 레벨 FK, cascade)을 의도적으로 안 쓴다(`schema.prisma` 최상단 정책,
§2-1과 직결) — 즉 관계를 스칼라 필드(`tripId`, `tripItemId` 등)로만 표현하고, 자동 cascade
삭제가 없다. **새 테이블이 다른 테이블을 참조하면, 그 참조 대상이 삭제될 때 명시적으로 정리하는
코드를 같이 짜야 한다** — 계정삭제(§2-1)뿐 아니라 `TripsService.removeItem()`같은 일반 삭제
경로도 마찬가지(예: 기록 삭제 시 `TripItemDecoration`을 같이 지움).

### 3-3. 마이그레이션 생성/적용 흐름

- 로컬: `npx prisma migrate dev --name <설명>` — 스키마 변경 후 마이그레이션 파일 생성 + 적용.
- 운영: `npx prisma migrate deploy`(`deploy.sh`가 자동 실행, §5-3) — 새 마이그레이션만 순서대로
  적용, pending 없으면 아무것도 안 함(멱등).
- **PGlite(로컬 임베디드 DB) shadow DB 함정**: `migrate dev`가 변경 검증용으로 자동 만드는
  shadow database가 PGlite의 단일 연결 구조와 충돌해서 `P3006`("type already exists") 류
  에러가 남. 우회법(상황에 따라):
  1. `prisma migrate diff --from-schema-datamodel --to-schema-datamodel`로 shadow DB 없이
     순수 스키마 diff만 생성(스키마만 바뀌고 DB 상태 드리프트가 없을 때).
  2. `--from-url`로 살아있는 PGlite에 대고 diff(DB 상태 드리프트만 있을 때) — 이것도 연결
     오염(prepared statement 충돌)을 일으킬 수 있는데, 그럴 땐 `DATABASE_URL`에
     `&pgbouncer=true` 쿼리파라미터를 붙이거나(스크립트들이 이미 이렇게 함, §4-1) `db:dev`
     서버를 재시작(`.pglite` 디스크에 영속되니 데이터 유실 없음).
  3. 진짜 shadow DB가 필요하면 두 번째 PGlite 인스턴스를 별도 포트로 띄워 그걸 shadow로 지정.
- 적용 후 `npx prisma migrate status`로 pending 확인하는 습관을 들일 것 — 특히 운영 DB를
  다룰 때(§5-3 배포 함정 참고).
- **⚠️ additive NOT NULL 컬럼은 반드시 DEFAULT/백필과 함께**: 기존 행이 있는 운영 테이블에
  DEFAULT 없는 NOT NULL 컬럼을 추가하면 마이그레이션이 그 자리에서 실패한다. 로컬 dev DB는
  해당 테이블이 비어있는 경우가 많아 `prisma migrate dev`가 DEFAULT 없이 SQL을 만들어줘도
  로컬에선 통과해버려서 이 문제를 가린다(MP 흡수 P1의 `DiaryEditorState.dayNumber`, P2의
  `Trip.updatedAt`에서 실제로 겪음 — 둘 다 로컬은 빈 테이블이라 통과했지만 생성된
  `migration.sql`은 운영의 기존 행 앞에서 그대로 실패했을 것). 생성된 `migration.sql`을 항상
  열어서, 기존 행이 있는 테이블에 NOT NULL 컬럼을 추가하는 줄엔 `DEFAULT ...`가 붙어있는지
  직접 확인할 것(nullable 컬럼은 해당 없음).

---

## 4. 로컬 개발·테스트

### 4-1. PGlite 기반 로컬 DB

`npm run db:dev`(`scripts/dev-db.mjs`) — PGlite(WASM Postgres)를 표준 와이어 프로토콜로
`127.0.0.1:5432`에 노출, `.pglite/` 디렉터리에 영속. Docker 없이 바로 쓸 수 있는 대체재(진짜
Postgres를 쓸 수 있으면 그쪽을 우선 — 아래 §4-3).

**⚠️ PGlite는 PostGIS를 지원하지 않는다.** `PlaceCacheService.hasPostgis()`
(`src/modules/places/place-cache.service.ts`)가 `pg_extension` 조회로 매 연결마다 감지(결과
캐시)하고, PGlite에서는 항상 `false`가 나온다. 공간 검색이 필요한 코드는 **반드시** 이 패턴을
따를 것:
```ts
async findNearbyForRecordMatch(lat, lng, radiusMeters, limit) {
  const usePostgis = await this.hasPostgis();
  if (usePostgis) {
    try {
      return await this.prisma.$queryRaw`... ST_DWithin ...`;
    } catch (e) {
      this.logger.warn(`PostGIS 쿼리 실패 → JS haversine 폴백: ${e.message}`);
    }
  }
  return this.findNearby(lat, lng, radiusMeters, limit); // JS haversine
}
```
이렇게 안 하면 로컬(PGlite) 테스트가 아예 안 돌아간다 — capability 감지로 자동 분기해야 로컬은
폴백 경로를, 운영(PostGIS 있음)은 `ST_DWithin` 경로를 각각 정상적으로 탄다.

### 4-2. verify 스크립트 컨벤션

이 레포는 별도 테스트 프레임워크(jest 등) 없이, 실제 Nest 애플리케이션(컨텍스트 또는 HTTP
서버)을 띄워서 실제 코드 경로를 검증하는 자체 스크립트 컨벤션을 쓴다. 전부 `npm run <이름>:verify`
로 실행하고, ✅/❌ 로 라인별 결과 + 마지막에 `N/M 통과` 형식으로 출력.

| 스크립트 | 명령 | 대상 |
| --- | --- | --- |
| `scripts/verify-regions.ts` | `npm run regions:verify` | 지역 정규화 |
| `scripts/verify-place-cache.ts` | `npm run places:verify` | 장소 캐시(TourAPI/카카오) |
| `scripts/verify-place-master.ts` | `npm run placemaster:verify` | Place Master 연동 |
| `scripts/verify-resilience.ts` | `npm run resilience:verify` | 외부 API 장애 대응 |
| `scripts/verify-rate-limit.ts` | `npm run ratelimit:verify` | throttling |
| `scripts/verify-optimization-engine.ts` | `npm run engine:verify` | 추천/코스 엔진 |
| `scripts/verify-async-queue.ts` | `npm run queue:verify` | BullMQ 큐 |
| `scripts/verify-trip-p2.ts` | `npm run trips:verify` | 여행기록(TR) 전체 — 가장 큰 스위트 |
| `scripts/verify-env-profiles.ts` | `npm run env:verify` | 환경 프로파일 분리 |
| `scripts/try-course-*.ts` | `npm run course:try`/`ui`/`full`/`scenarios` | 코스 엔진 수동 QA 하네스(verify는 아니지만 같은 계열) |

**새 기능을 추가하면 해당 verify 스크립트에 케이스를 추가**(또는 새 스크립트 생성 후
`package.json`에 등록). 시드/verify/try 스크립트는 전부 시작 직후 `assertNotProduction()`
(`scripts/lib/guard-not-production.ts`)을 호출해서 실수로 운영 DB(`APP_ENV=production`)에
대고 도는 걸 막는다 — 새 스크립트를 만들 때도 이 가드를 제일 먼저 넣을 것.

### 4-3. 로컬 Docker

`docker-compose.yml`(postgis + redis + minio) — `docker compose up -d`로 기동. Docker가 없으면
개별 설치 + `.env` 접속정보만 맞추면 됨.

**로컬 Mac(Apple Silicon)이 arm64라 운영 EC2(t4g.small)와 동일 아키텍처** — 즉 로컬 Docker에서
이미지를 네이티브로 띄워 검증하면 그게 곧 운영 아키텍처 검증이 된다(에뮬레이션에 가려지지 않게
`docker image inspect <image> --format '{{.Architecture}}'`로 실제 `arm64`인지 꼭 확인할 것 —
§5-1의 실제 사고 참고).

---

## 5. 배포 함정 (이번에 실제로 데인 것)

### 5-1. arm64(t4g) 이미지 주의

**모든 컨테이너 이미지가 arm64 매니페스트를 실제로 갖고 있는지 확인할 것** — 태그 이름만 보고
믿으면 안 된다.

**실제 사고**: DB 이미지로 `postgis/postgis:16-3.4`(Docker Hub)를 썼는데, 이 태그가 **amd64
단일 아키텍처**였다(`docker manifest inspect postgis/postgis:16-3.4`로 확인 — manifest list가
아니라 단일 manifest). 운영 EC2(arm64)에 배포하자 `exec format error`로 크래시 루프. **로컬
Apple Silicon Mac에서는 Docker Desktop의 투명 에뮬레이션(Rosetta/QEMU) 때문에 문제없이 도는
것처럼 보였다** — 로컬 검증이 아키텍처 문제를 못 잡아낸 사례.

**해결**: DB 이미지를 **`ghcr.io/baosystems/postgis:16-3.4`**(진짜 멀티아치, amd64+arm64 OCI
이미지 인덱스)로 교체(`docker-compose.yml`/`docker-compose.staging.yml`/`docker-compose.prod.yml`
전부, CI의 `.github/workflows/deploy.yml` service 컨테이너 3곳도 동일). 커스텀 Dockerfile
(`FROM postgres:16` + `apt-get install postgresql-16-postgis-3`)도 검토했으나, **GitHub
Actions의 `services:` 컨테이너는 사전빌드 이미지만 pull 가능하고 커스텀 빌드를 지원 안 해서**
CI 일관성을 위해 baosystems 쪽을 채택.

**새 이미지를 추가/교체할 때**: `docker manifest inspect <image>`로 `architecture: arm64` 항목이
실제로 있는지 먼저 확인하고, 로컬 Mac에서 띄운 뒤 `docker image inspect --format
'{{.Architecture}}'`로 재확인.

### 5-2. `DEPLOY_TAG` 핀 — `:latest` 함정

`docker-compose.prod.yml`의 `app` 서비스는 `image: triplog-backend-app:${DEPLOY_TAG:-latest}`.
**`DEPLOY_TAG` 없이 그냥 `docker compose up -d app`을 실행하면 `latest`로 조용히 폴백**되는데,
이 `latest` 태그는 커밋 SHA 태깅 체계 도입 이후로 갱신된 적이 없어서 오래된(라우트가 통째로
빠진) 이미지로 떨어진다.

**항상 `.last_good_tag` 파일 값을 읽어서 명시**:
```bash
GOOD_TAG=$(cat ~/triplog-backend/.last_good_tag)
DEPLOY_TAG=$GOOD_TAG docker compose -f docker-compose.prod.yml up -d app
```
정상 배포는 `deploy.sh <git-sha>`(§5-3)가 이 태깅을 알아서 하므로, 이 문제는 **`.env`만 바꾸고
앱만 재기동하고 싶을 때** 등 `deploy.sh`를 안 거치고 수동으로 `up -d app`을 칠 때만 해당.

### 5-3. DB 이미지 교체 절차

DB 베이스 이미지(예: musl↔glibc, §5-4)를 바꿔야 할 때의 안전한 순서 — **원본 볼륨은 절대
건드리지 않고 새 볼륨에 fresh init**:

1. `pg_dump`로 백업 먼저(로컬+S3 둘 다, 유효성 확인 — gzip 무결성/헤더/`CREATE TABLE` 개수 대조).
2. 원본 볼륨(`triplog-backend_pgdata`)은 그대로 두고, **새 볼륨**(`pgdata_postgis` 등)에 새
   이미지로 fresh init.
3. 백업을 새 인스턴스에 복원.
4. row 수가 교체 전 기준값과 일치하는지 확인 후에만 `app` 전환.
5. 실패하면 즉시 원본 볼륨·이미지로 롤백(compose 파일을 원래 이미지/볼륨명으로 되돌리고
   `up -d db`).

전체 명령과 각 단계 롤백 절차는 [`09_PROD_DEPLOY_RUNBOOK.md`](./09_PROD_DEPLOY_RUNBOOK.md)에
정리돼 있음 — DB 이미지를 다시 바꿔야 할 일이 생기면 그 문서부터 볼 것.

### 5-4. `pg_dump` 버전 스큐 — `\restrict` 메타커맨드

**실제 사고**: 원본(구버전) `pg_dump`가 만든 plain-text SQL 덤프에 `\restrict`/`\unrestrict`
psql 메타커맨드가 앞뒤로 감싸져 있는데, 복원 대상 이미지에 딸려온 **더 오래된 `psql`**이 이
커맨드를 인식 못 해(`invalid command \restrict`) 복원이 사실상 실패했다(스키마가 거의 안
만들어짐 — `ON_ERROR_STOP`은 이 종류의 클라이언트측 파싱 실패는 안 잡아줌).

**해결**: `pg_dump -Fc`(custom format, 바이너리 아카이브)로 뜨고 `pg_restore`로 복원. custom
format은 psql 메타커맨드 자체가 안 쓰이는 구조라 버전 스큐와 무관하게 안전하다.
```bash
pg_dump -U triplog -Fc -d triplog -f backup.dump   # 백업
pg_restore -U triplog -d triplog --no-owner --no-privileges backup.dump   # 복원
```
plain-text(`-Fp`, `pg_dump` 기본값) 덤프를 다른 버전의 postgres/psql로 옮길 계획이면 미리
이 문제를 의심할 것.

### 5-5. musl↔glibc collation

**alpine(musl libc) 이미지에서 debian(glibc) 계열 이미지로 DB 볼륨을 그대로 재사용하면 안 됨.**
두 libc의 로케일 콜레이션(정렬 규칙)이 같은 로케일 이름이어도 실제로 다르게 동작할 수 있어서,
기존 텍스트 컬럼 인덱스가 이전 콜레이션 기준으로 만들어진 채 새 libc 환경에서 읽히는 상태가
된다 — 재색인 전까지 인덱스 스캔 결과가 조용히 틀릴 위험.

**회피**: 볼륨을 그대로 안 옮기고, §5-3의 절차대로 **논리 복원**(`pg_dump`/`pg_restore`)으로
새 클러스터를 처음부터 다시 만든다 — 복원 시 모든 인덱스가 새 환경의 콜레이션으로 처음부터
새로 만들어지므로 문제가 안 생긴다.

### 5-6. 배포 = SSH(rsync), SSM 아님

배포 실행 경로는 **SSH + rsync**다 — GitHub Actions의 `deploy-production` job(`webfactory/
ssh-agent` + `rsync` + `ssh ... deploy.sh`)과 수동 배포(`08_DEPLOYMENT.md §2`의 rsync+ssh
절차)가 동일한 메커니즘. **AWS Systems Manager(SSM)는 설정돼 있지 않다** — 인스턴스 역할
(`triplog-ec2-backup-role`)에 SSM 관련 IAM 권한이 전혀 없고, 인스턴스 자체가 SSM에 등록돼
있지도 않다(직접 `aws ssm describe-instance-information`으로 실측 확인, 빈 목록).

- 보안그룹(`triplog-ec2-sg`)의 SSH(22)는 관리자 IP만 화이트리스트 — GitHub 호스팅 러너의 동적
  IP는 막혀 있어서, `deploy-production`은 현재 `workflow_dispatch` 수동 트리거만 되고 실제로는
  주로 **로컬에서 직접 SSH로 `deploy.sh` 실행**하는 방식을 씀. 상세: `08_DEPLOYMENT.md §7-1`.
- `deploy.sh` 자체(빌드→마이그레이션→컨테이너 교체→헬스체크→실패 시 자동 롤백)는
  `scripts/deploy/deploy.sh <git-sha>` — 새 이미지로 마이그레이션까지 성공해야 컨테이너를
  교체하고, 헬스체크 실패 시 `.last_good_tag`로 재빌드 없이 즉시 롤백한다.

### 5-7. S3 버저닝 + 계정삭제

미디어 버킷에 버저닝을 켜면(TR-SRV-007의 정리 스크립트가 실수로 지운 파일을 며칠간 복구할 수
있게 하려고 켬, noncurrent 3일 만료 lifecycle과 함께) **일반 delete는 실제 데이터를 안 지우고
delete marker만 남긴다.** 계정삭제(privacy 요구사항)는 이걸로는 부족 — 탈퇴 유저의 미디어가
그 며칠간 여전히 복구 가능한 상태로 남아버림.

**해결**: `S3Service.deletePrefixAllVersions(prefix)`(`src/integrations/s3/s3.service.ts`) —
`ListObjectVersionsCommand`로 모든 버전+delete marker를 나열해서 버전 ID까지 지정한
`DeleteObjectsCommand`로 영구 삭제. `AccountService.deleteAccount()`가 이걸 쓰고
(`this.s3.deletePrefixAllVersions('media/${userId}/')`), 정리 스크립트(`media-cleanup.ts`)는
의도적으로 일반 `deletePrefix()`를 그대로 씀(복구 가능해야 하니까) — **이 둘을 헷갈리면 안 됨.**

**필요한 IAM 액션**(EC2 인스턴스 역할의 `triplog-s3-media-access` 인라인 정책): 일반
`s3:ListBucket`/`PutObject`/`GetObject`/`DeleteObject`에 더해, 버전 지정 삭제를 위해
**`s3:ListBucketVersions`/`s3:GetObjectVersion`/`s3:DeleteObjectVersion`**이 추가로 필요
(빠지면 `deletePrefixAllVersions`가 `AccessDenied`로 조용히 실패 — `try/catch`에 걸려서 API는
200을 반환하는데 실제로는 S3가 하나도 안 지워지는 프라이버시 회귀가 생긴다).

---

## 6. 데이터 계층 경계 (데이터 담당 ↔ 서버)

지역/장소 데이터는 **두 체계가 아직 통합 안 된 채 공존**한다(`prisma/schema.prisma` 주석 참고).

| | 레거시(서버 자체 구축) | canonical(데이터 담당 반입, 2026-08-04) |
| --- | --- | --- |
| 지역 | `TourRegion`/`TourRegionAlias`(정수 id = `areaCode*100 + sigunguCode`) | `Region`/`RegionAlias`(문자열 id, 예: `"sido:1"`/`"sgg:1_1"`) |
| 장소 | `PlaceCache`(TourAPI/카카오 부분 미러, `contentId` 문자열 id) | `Place`/`PlaceExternalLink`/`PlaceMergeCandidate`/`PlaceMergeLog`(Place Master) |

- **레거시 `TourRegion`은 원래 이름이 `Region`이었는데 2026-08-04에 개명**됐다(§3-1 사례) —
  데이터 담당 쪽이 보내는 새 `Region`(문자열 id)과 이름이 겹쳐서, 앞으로 데이터 담당이 보내는
  업데이트가 매번 재개명 없이 그대로 들어오게 하려고 **서버 쪽 기존 모델을 양보**하는 방향을
  택함.
- `Trip.areaCode`/`Course.targetArea`/`RegionProfile.areaCode` 등 기존 코드는 여전히
  `TourRegion` 체계(정수 `areaCode`)를 그대로 씀 — canonical `Region`을 직접 참조하지 않아서
  이번 통합의 영향을 안 받음.
- `PlaceMasterService`(`src/modules/places/place-master.service.ts`)는 이미 `courses.service.ts`
  의 코스 생성 흐름에 best-effort로 배선돼 있음(§2-6 예시 1 참고) — 사용자가 선택한 장소를
  Place Master에 연결하는 용도.
- **아직 통합 안 된 지점(공동 후속 과제, `07_NEXT_STEPS.md` 참고)**:
  - 추천/코스 엔진(region-similarity 등)의 지역 체계 전면 통합(`TourRegion`↔`Region`).
  - `courses.service.ts`의 Place Master 연동 2개 메서드(스키마·독립 유틸만 반입된 상태, 실제
    엔진 배선은 미완).
- 새 코드를 짤 때: **지역 코드가 필요하면 지금은 `TourRegion`/`areaCode`를 쓰는 게 기존 코드와
  일관적**이다(canonical `Region`으로 넘어가는 건 후속 통합 작업의 일부로 진행할 것 — 지금
  섣불리 섞으면 두 체계가 더 꼬인다).

### 6-1. 지도 bbox 조회(MAP-BE-003)가 Place Master 전환을 기다리는 두 가지

지도 영역 조회(`GET /map/places`)는 지금 **`PlaceCache`를 소스로 쓴다** — canonical `Place`
Master가 원래 이 용도지만 2026-08-30 기준 **운영에 0건**이고 데이터 담당이 재설계 중이라
의존할 수 없었다(`PlaceCache`는 같은 시점 442건). 그래서 **완료조건 중 두 가지를 지금은
충족하지 못하며, 임의로 충족 처리하지 않고 응답 플래그로 그대로 노출한다**:

| 완료조건 | 현재 | 응답 플래그 | Place Master 전환 시 |
| --- | --- | --- | --- |
| "ACTIVE 장소만" | ❌ `PlaceCache`에 운영상태 컬럼 자체가 없음(`PlaceStatus`/`isSearchable`은 `Place`에만) | `activeFilter: false` | `status='ACTIVE'` 조건이 붙으며 `true` |
| 영역 커버리지 | ⚠️ `PlaceCache`는 "한 번이라도 조회된 장소"만 쌓이는 캐시라 빈 영역 존재(442건이 0.1°셀 159개에 분산) | `coverage: 'partial'` | 전수 데이터라 `'full'` |

전환은 `MapBboxSource` 인터페이스(`src/modules/map/map-bbox.source.ts`) 구현체를 갈아끼우는
것으로 끝나게 만들어 뒀다 — 호출부(`MapService`)와 응답 계약은 안 바뀐다.

**프론트는 `coverage`/`activeFilter`를 반드시 읽을 것** — `coverage: 'partial'`인데 빈 배열이
오면 "그 지역에 장소가 없다"가 아니라 "아직 데이터가 안 쌓였다"이므로, 안내 문구가 달라야 한다.

### 6-2. 관련 다이어리 랭킹 신호 — 누가 뭘 채우나 (MAP-BE-008)

관련 다이어리 점수는 `5×저장 + 3×좋아요 + 1×시청`(`src/modules/map/map-diary-rank.ts`)인데,
**2026-08-30 기준 3개 중 1개만 실재**한다. 없는 신호를 있다고 가정하지 않고 0으로 넣은 뒤 응답
`signals`로 노출한다(§6-1의 `coverage`와 같은 방식).

| 신호 | 상태 | 근거 | **채우는 주체** |
| --- | --- | --- | --- |
| `like` | ✅ 집계됨 | `Trip.likeCount`(집계 컬럼) + `Like` 테이블, `toggleLike()`가 트랜잭션으로 원자 갱신 | 이미 있음(social 트랙) |
| `save` | ❌ 모델 없음 | 다이어리 저장/북마크 모델이 스키마에 아예 없음. `SavedPlace`는 **장소 찜**이라 별개 | **미정** — 다이어리 저장 기능이 제품에 생기면 그 트랙 |
| `view` | ❌ 집계 안 됨 | `Trip`에 조회수 컬럼 없음. `BehaviorLog`의 `DIARY_IMPRESSION`/`DIARY_CLICK`은 **MAP P1에서 액션 이름만 등록한 껍데기**이고 이를 기록하는 코드가 0곳, 운영 `behavior_logs`도 0행이었음 | **search 트랙(SEARCH-DATA)** — 노출이력·인기지표 소관 |

⚠️ **MAP 트랙은 이 신호들을 소비만 한다.** 특히 `view`는 "노출이력"이라 search 트랙의 SEARCH-DATA
범위이므로, 나중에 신호를 붙일 때 MAP 쪽에 중복 구현하지 말 것 — `map-diary-rank.ts`의 `scoreDiary()`
입력에 값만 채우면 가중치·감쇠는 그대로 동작한다.

그래서 현재 정렬은 실질 **"좋아요순 → 최신순"**이고, log1p 감쇠도 신호가 하나뿐이라 순위를 못 바꾼다
(단조 변환). 신호가 2개 이상 실재해야 감쇠가 본래 역할(쏠림 방지)을 한다.

### 6-3. 지도 행동 이벤트 배선표 (MAP-BE-014)

지도 행동은 전부 `BehaviorLoggerService`(@Global, **절대 throw 안 함**) 하나만 거친다 — 로그 적재
실패가 지도 기능 실패로 이어지지 않는다(014-⑤, 역검증으로 확인: 적재를 강제 실패시켜도 마커·bbox·
검색·상세·찜·길찾기 API 는 전부 정상 응답).

액션은 **서버가 쏘는 것**과 **프론트가 `POST /behaviors` 로 보내는 것**이 나뉜다. 후자를 "껍데기"로
오해해서 서버에 억지로 배선하면 의미 없는 중복 로그만 쌓인다.

| 액션 | 발화 주체 | 발화 지점 |
| --- | --- | --- |
| `MAP_ENTER` | server | 찜 마커 조회 / bbox 영역 조회 |
| `MAP_SEARCH` | server | 지도 검색(002) |
| `MAP_FILTER` | server | 카테고리 필터(004) — **"전체(7종)"일 땐 안 쏨**(모든 조회가 남으면 신호가 무의미) |
| `PLACE_SAVE` / `PLACE_UNSAVE` | server | 찜(006/007) |
| `PLACE_DETAIL_VIEW` | server | 장소 상세(005) — 마커를 탭하면 이게 호출되므로 사실상 마커 클릭과 같은 이벤트 |
| `DIARY_IMPRESSION` | server | 관련 다이어리 노출(008) |
| `ROUTE_REQUEST` | server | 길찾기(010) |
| `NAVIGATION_START` | server | 외부 안내 시작(013) |
| **`MAP_MARKER_CLICK`** | **client** | 마커 탭 — 상세를 열면 `PLACE_DETAIL_VIEW` 가 따로 남으므로 "탭만 하고 안 여는" 경우를 구분하고 싶을 때만 |
| **`DIARY_CLICK`** | **client** | 다이어리 카드 탭 — 앱 내 화면 전환이라 **서버 호출 자체가 없어** 서버가 쏠 수 없다 |

**축 필드(014-②③)**: 장소 행동은 `contentId`(=place_id) + `categoryCode` + `regionId`, 다이어리 행동은
`contentId`(=추천이 시작된 place_id) + `meta.diaryIds`. 축 보강용 `place_cache` 조회는 실패해도
액션 자체는 남긴다(fire-and-forget).

> ⚠️ **행동 로그에 좌표 원본을 넣지 말 것.** 현위치는 물론 **뷰포트 bbox 도 금지**다(DATA-009-④).
> P2 에서 만든 bbox 로그가 P5 프라이버시 결정 이전 코드라 좌표를 남기고 있었고 P6 에서 제거했다 —
> 같은 트랙 안에서 규칙이 갈리면 안 된다. 개인화(014-④ SEARCH-DATA)에 실제로 쓸모 있는 축은 raw
> 좌표가 아니라 **region 이므로**, 이미 조회해 온 row 에서 대표 `regionId` 를 뽑아 넣는다(추가 쿼리 0).
> 유도가 비싸지는 경우엔 넣지 말고 그냥 비워둔다.

---

### 6-4. Swagger 스펙을 뽑을 때 — 반드시 빌드 산출물에서

`nest-cli.json` 에 `@nestjs/swagger` CLI 플러그인이 켜져 있다(`introspectComments:true`).
이 플러그인은 **빌드타임 TS 트랜스포머**라, `ts-node` 로 소스를 직접 로드해 `SwaggerModule.createDocument()`
를 호출하면 플러그인이 돌지 않아 **`@Query() dto: XxxDto` 로 받는 쿼리 파라미터가 스펙에서 통째로
사라진다.** 실제로 이걸 모르고 "지도 검색·bbox 에 파라미터 문서화가 없다"는 오진을 낸 적이 있다
(2026-08-30). 응답 DTO 는 `@ApiProperty` 를 손으로 달아둬서 멀쩡히 나오기 때문에 더 헷갈린다.

→ 스펙 실측은 `npm run swagger:dump` (내부적으로 `npm run build` 후 `dist` 를 로드) 로만 한다.
`scripts/dump-swagger.ts` 는 dist 가 없으면 아예 실패하도록 막아 뒀다.

**유니온 타입은 플러그인이 추론 못 한다.** `category?: string | string[]` 같은 필드는 플러그인이
`$ref: '#/components/schemas/Object'` 라는 무의미한 스키마를 만든다 — 이런 필드는 `@ApiPropertyOptional({ type: String, ... })`
로 문서용 타입을 직접 박아야 한다(`MapCategoryQueryDto` 참고).

**문서 body 와 런타임 검증 DTO 가 달라도 된다.** `POST /map/directions/navigate` 는 런타임 검증은
`DirectionsRequestDto`(directions 와 공유)를 쓰지만, 핸들러가 `origin` 을 읽지 않고 런타임도 강제하지
않는다. 문서상 `origin` 이 required 로 보이면 프론트가 **쓰지도 않는 현위치 좌표를 보내도록 유도**해
"내비 딥링크에 출발지를 싣지 않는다"는 결정과 충돌하므로, `@ApiBody({ type: NavigateRequestDto })`
로 문서 스키마만 `{destination, mode}` 로 갈아끼웠다. 로직·검증은 무변경.

## 7. 참조 문서

| 문서 | 내용 |
| --- | --- |
| [`00_STATUS.md`](./00_STATUS.md) | 완료/미완료 현황 — 단일 진실 소스, 새 작업 시작 전 여기부터 |
| [`04_BACKEND_DESIGN.md`](./04_BACKEND_DESIGN.md) | 백엔드 설계 상세(에러 포맷 §7 포함) |
| [`08_DEPLOYMENT.md`](./08_DEPLOYMENT.md) | 배포 인프라(EC2/시크릿/CI/CD/보안그룹) |
| [`09_PROD_DEPLOY_RUNBOOK.md`](./09_PROD_DEPLOY_RUNBOOK.md) | 운영 배포 절차서(DB 이미지 교체 등 위험 단계 롤백 포함) — 브랜치 상태는 §1 참고 |
| [`03_TODO.md`](./03_TODO.md) / [`07_NEXT_STEPS.md`](./07_NEXT_STEPS.md) | 남은 작업/다음 단계 |
| [`05_BUILD_PROGRESS.md`](./05_BUILD_PROGRESS.md) | 구현 이력(세부 변경 로그) |
| [`06_TAGGING_SCHEME.md`](./06_TAGGING_SCHEME.md) | 태깅 체계 |

**프론트 연동 노트**: 이 레포 안에서 프론트엔드 배포/연동 관련 별도 문서를 찾지 못함
(CORS_ORIGINS는 `.env`에서 관리, `main.ts`에 기본값 정의 — 로컬 개발 포트만 등록돼 있고 운영
프론트 도메인은 아직 없음). 프론트 쪽 핸드오프 자료가 별도로 있다면 이 표에 추가할 것.
