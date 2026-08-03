# Triplog 백엔드 — 상태 (단일 진실 소스)

> 기준일: 2026-07-31 · 이 문서가 "지금까지 완료된 것 / 다음에 할 것"의 단일 기준이다.
> 태스크를 새로 진행할 때는 **여기부터 갱신**한다. 세부 구현 이력은 [05_BUILD_PROGRESS.md](./05_BUILD_PROGRESS.md), 사람이 해야 할 액션은 [07_NEXT_STEPS.md](./07_NEXT_STEPS.md) 참고.
> 동기화 상태: git(`origin/main`) = 로컬 = EC2(`43.201.230.238` / `dam-gil.duckdns.org`) — 코드 기준 완전 일치(2026-08-03 확인, AI-SRV-001 환경 프로파일 반영(EC2 `.env`에 `APP_ENV=production` 추가, 스키마 변경 없음) — `/health` `appEnv:production`+`status:ok` 실측, `seed-regions.ts`/`verify-regions.ts` production 가드 차단 실측 확인).
> **2026-07-31 Notion 완료기준 대조 검증** 수행 — 아래 각 태스크에 ✅검증완료/⚠️갭있음 반영, 하단 [갭 후속 목록](#갭-후속-목록-우선순위별-2026-07-31-검증) 참고. 코드 변경 없음(검증·문서화만).

---

## ✅ 완료 — 서버 기반 태스크 (COM-SRV)

| 항목 | 근거 |
| --- | --- |
| **COM-SRV-001** 환경/DB 분리 | 로컬 `docker-compose.yml`(PostGIS+Redis+minio, 또는 PGlite/s3rver 대체) vs 운영 `docker-compose.prod.yml`(EC2, app+db 2개만) + `.env`/`.env.example` 분리(`.env`는 `.gitignore`) — [08_DEPLOYMENT.md §2-3](./08_DEPLOYMENT.md) |
| **COM-SRV-002** 서버+HTTPS | AWS EC2(t4g.small, ap-northeast-2) 단일 인스턴스 배포(2026-07-28, [08_DEPLOYMENT.md](./08_DEPLOYMENT.md)) + Caddy 자동 Let's Encrypt HTTPS(`dam-gil.duckdns.org`, 커밋 `05f517d`, 2026-07-31), 직접 IP HTTP 접근도 병행 유지 |
| **COM-SRV-003** 관계형 DB+CRUD | `prisma/schema.prisma`(PostgreSQL) + B1~B9 전체 CRUD 모듈(인증/여행기록/미디어/피드·소셜/모더레이션/추천/코스) — [03_TODO.md](./03_TODO.md) Phase 2 |
| **COM-SRV-004** 인증·암호화·접근제어(+계정삭제 완전 purge) | 이메일 가입/로그인 JWT(access/refresh)+bcryptjs 해시, `JwtAuthGuard`/`AdminGuard`(B3/B7) + `DELETE /account` 전체 데이터 purge — Prisma 스키마 전체 userId 참조 테이블 감사 후 누락돼 있던 `Course`/`CourseEvent`/`BehaviorLog` purge 추가·라이브 재검증 완료(커밋 `8ff3d21`, 2026-07-31) |
| **COM-SRV-005** 로깅/관측 | 요청 응답시간/requestId 미들웨어(`d2c41e2`) + 외부 API(TourAPI/카카오) 성공·실패·소요시간 로깅(`f498bb5`) + 에러 구조화 로깅+마스킹 정책(`99a195b`) + 좌표 정밀도 절삭(`f6b8602`) — 실 트래픽(정상/4xx/404/외부API실패/좌표포함 요청)으로 라이브 검증, 시크릿·원본 좌표 0건 유출 확인. 정책 문서: [04_BACKEND_DESIGN.md §6.4](./04_BACKEND_DESIGN.md) |

---

## ✅ 완료 — 그 외

| 항목 | 근거 |
| --- | --- |
| **추천/코스 엔진(B8/B9)** | 다축 규칙기반 추천(`tag-rules.ts`/`course-score.ts`) + 다일차 코스 생성(`course-assembly.ts`/`courses.service.ts`), 실 TourAPI 검증 — [05_BUILD_PROGRESS.md §2](./05_BUILD_PROGRESS.md) |
| **카카오 로그인·Local 연동** | `POST /auth/kakao`(에러 경로 검증 완료, 실토큰 e2e는 미완료 — 아래 참고) + 카카오 Local 카페·맛집 개인화 레인(`kakao-local.service.ts`), 2026-07-29 |
| **QA Tier-1 버그픽스** | mustInclude/liked 오매칭(`5321564`) · 역사 랜드마크 오분류(`bfe796c`) · 다일차 레인 균형+유사상품군 dedup(`62ae7d9`) · 시나리오 스냅샷 갱신(`d50eee9`) — 4건 모두 EC2 라이브 스모크 검증 완료(2026-07-31: 첨성대→역사문화, 해운대해수욕장 mustInclude 정확 매칭 확인) |
| **배포/백업/복원** | EC2 Docker Compose 배포 + 일일 PostgreSQL 백업(S3, IAM 역할) + 복원 리허설 완료 — [08_DEPLOYMENT.md](./08_DEPLOYMENT.md). **단, 복원 리허설은 1회성 — [갭#7](#갭-후속-목록-우선순위별-2026-07-31-검증) 참고** |

---

## 🔍 Notion 완료기준 대조 검증 (2026-07-31)

> 방법: 각 태스크의 완료기준 세부항목을 코드/커밋 근거로 O(부합)/부분/X(미충족)로 대조. 근거 없는 항목은 추정하지 않고 "미확인"으로 표기. **코드 변경 없음 — 검증만.**

| 태스크 | 판정 | 세부 |
| --- | --- | --- |
| **AI-SRV-001** 개발·검증·운영 환경 분리 | ✅검증완료(2026-08-03) | **완료기준**: "각 환경이 독립적으로 실행되고 데이터와 설정이 분리된다." **결정됨**: 공모전 MVP 규모라 상시로 떠 있는 별도 스테이징 서버는 안 만들고, `local`/`staging`/`production` 3개를 **설정 기반 프로파일**로 정의 — staging 은 "배포 가능한 프로파일"(필요할 때만 별도 DB로 뜸, 추가 인프라 비용 없음)이지 상시 인스턴스가 아님. AI-SRV-017(CI/CD 배포 단계 분리)에서 이 프로파일을 배포 타깃으로 그대로 재사용할 계획. ① **환경 분리**: `src/config/app-env.ts`(`resolveAppEnv()`, `APP_ENV`∈{local,staging,production}, 모르는 값/미설정은 안전하게 local) — `/health` 응답에 `appEnv` 필드로 지금 뜬 프로세스가 어느 프로파일인지 바로 확인 가능, 부팅 로그에도 `[APP_ENV=...]` 노출. NODE_ENV 와 별개 변수(Dockerfile 이 이미지 레벨에서 이미 NODE_ENV=production 고정 — staging 도 운영과 동일 성능 특성으로 검증하려는 의도라 그대로 두고, DB/키/가드/로그레벨을 가르는 신호만 APP_ENV 로 분리). ② **DB·키 분리**: `src/config/load-env.ts` 가 `.env.{profile}` 을 우선 읽고 기존 `.env` 로 폴백(하위호환 — 로컬은 그대로 동작). `docker-compose.staging.yml`(신규, prod 와 이미지/구조 동일·컨테이너명·포트(3101)·볼륨만 분리) + `.env.staging`. 운영은 파일명을 `.env.production` 으로 안 바꿈(docker compose 자체의 `${POSTGRES_PASSWORD}` 치환이 리터럴 `.env` 만 자동으로 읽어서 — 바꾸면 그 치환이 깨짐, 실익 없는 위험) 대신 `docker-compose.prod.yml` 에 `APP_ENV=production` 직접 고정 + 서버 `.env` 에도 같은 줄 추가(이중 안전장치). `.env.example` 은 세 프로파일이 하나의 템플릿을 공유한다고 헤더에 명시 + `APP_ENV` 키 추가. ③ **테스트 데이터 운영 유입 차단**: `scripts/lib/guard-not-production.ts`(`assertNotProduction()`) — 시드(`regions:seed`)·QA 하네스(`course:*`)·검증(`*:verify`) 11개 스크립트 전부가 DB 접근 전에 호출, `APP_ENV=production` 이면 즉시 `process.exit(1)`. ④ **로그 레벨**: `logLevelsFor()` — production 은 `error/warn/log` 만, local/staging 은 `debug` 추가. 배포 정책은 `docs/08_DEPLOYMENT.md` "환경 프로파일" 절에 문서화(운영 rsync+compose 절차, staging 기동/정리 명령). **검증**(`npm run env:verify`, 실제 코드로 자식 프로세스까지 띄워 확인, 11/11 통과): APP_ENV 정규화 규칙(미설정→local, 오타→local, staging/production 정확 인식) 4건, 로그레벨 프로파일별 차이 4건, `.env.staging` 이 실제로 우선 로드됨(자식 프로세스로 모듈 캐시 새로 해서 확인) 1건, **production 프로파일에서 시드 스크립트가 실제로 차단됨(exit≠0+가드 메시지)** 1건, **local(기본)에서는 안 막히고 정상 실행됨(무회귀)** 1건. **EC2 실측**(2026-08-03): `.env` 에 `APP_ENV=production` 추가 후 재배포 → `curl /health` 가 `appEnv:"production"`+`status:"ok"`(기존 동작 무회귀) 확인, `docker compose exec app`으로 `seed-regions.ts`·`verify-regions.ts` 둘 다 가드로 즉시 차단(exit=1, DB 미접근) 확인 — **운영 DB에 테스트 데이터 유입 0**. 기존 회귀 무손상: `regions:verify`(6/6)·`places:verify`(11/11)·`resilience:verify`(18/18)·`ratelimit:verify`(12/12)·`engine:verify`(13/13)·`queue:verify`(16/16)·`course:full`·`course:scenarios` 전부 재확인 |
| **AI-SRV-002** API 서버 | ✅검증완료 | 서버·HTTPS+도메인·인증+DB연결·헬스체크 4항목 전부 O |
| **AI-SRV-003** DB | ⚠️갭있음 | DB모델·개발운영분리 O, 인덱스(9개)·트랜잭션(4개 모듈) 있음. **외래키(`@relation`) 스키마 전체 0건**(스칼라 필드만) — **결정됨(2026-08-02)**: 당장은 스칼라 FK 정책 유지(앱 레벨 무결성), DB 레벨 FK는 `prisma migrate` 전환 시점에 도입, 그 전까지 스키마-purge 대조 회귀테스트로 보완(후속 등록, [갭#14](#갭-후속-목록-우선순위별-2026-07-31-검증)). **연결수·쿼리성능 모니터링 전무** → [갭#1](#갭-후속-목록-우선순위별-2026-07-31-검증)·[갭#2](#갭-후속-목록-우선순위별-2026-07-31-검증) |
| **AI-SRV-004** 최적화 엔진 실행 환경 보강 | ✅검증완료(2026-08-03) | 엔진(B9: `course-assembly.ts`/`course-router.ts` NN+2-opt/`course-score.ts`)은 이미 인앱에 존재 — 별도 마이크로서비스로 분리하지 않고 프로덕션 안전판만 조임. ① **입력검증**: days(1~5)/mustInclude(≤10)/liked(≤5)/transport 캡은 이미 있었음, **없던 건 area** — 존재하지 않는 TourAPI areaCode 가 조용히 새지 않게 COM-DATA-003 `SIDO_SEED`(실제 areaCode 17개)를 재사용해 `@IsIn` 검증 추가(새 목록 안 만듦), 위반 시 엔진 진입 전 400. ② **실행시간**: 1차 방어는 기존 입력 상한 — `pickDiverse()`가 이미 routeOrder()/2-opt 에 들어갈 집합을 최대 25개(days≤5×PLACES_PER_DAY=5)로 선별해둬서 O(n³) 2-opt 도 수 ms 로 안전. 그 위에 `twoOptOnce`가 200회마다 경과시간을 재고 예산(기본 500ms) 초과 시 best-so-far 를 반환하는 안전망 추가(캡이 나중에 느슨해져도 방어). ③ **메모리 제한**: `CANDIDATE_ROWS`/`KAKAO_SIZE`가 이미 클라이언트가 못 건드리는 고정 상수였음을 확인 — 로직 레벨 후보풀 상한으로 이미 충족, 주석으로 명시만 함. ④ **버전관리**: `Course.algoVersion`(additive) 신설 + `DEFAULT_ALGO_VERSION='v1-nn-2opt'`(course.config.ts, `tag-rules.ts TAG_MODEL_VERSION`과 동일 관례) — `ConfigService`로 `.env`의 `ALGO_VERSION`이 있으면 그걸, 없으면 기본값을 읽어 생성 시점에 결정, 저장·API 응답(생성/목록)에 노출(재배포 없이 env 값만 바꿔 A/B·디버깅·재현 가능). **검증**(`npm run engine:verify`, 실 Nest HTTP 서버로 진짜 요청, 12/12 통과): 없는 area(99999)→400+엔진 진입 전 Course row 미생성, 정상 생성 무회귀(201·5곳)+algoVersion 기본값 기록·노출, `ALGO_VERSION` env 변경 후(새 앱 인스턴스) 응답·DB 모두 반영, 입력 상한 최대치(n=25) 2-opt 실행시간 0ms(안전망 500ms 이내)+유효한 순열, budgetMs=0 강제해도 즉시 반환+유효한 best-so-far. 기존 회귀 무손상 확인: `course:full` 5케이스(이동수단 반경차이·must-include 앵커·다일차 분할·콜드스타트·blank프로필) 전부 정상, `course:scenarios` 12개+찜변경 비교 1개 전부 정상(algoVersion 필드가 스냅샷에 추가된 것 외 결과 동일) |
| **AI-SRV-005** 비동기 작업 큐 | ✅검증완료(2026-08-03) | **완료기준**: "최적화 작업 중에도 일반 API 요청이 차단되지 않는다." **선행(A) Redis 배포**: `docker-compose.prod.yml` 에 redis 서비스 추가(영속 볼륨 없음 — 캐시·쿼터·큐만 다뤄 재기동 유실 허용) → `/health` 가 `redis:up`+`status:ok` 로 전환(기존 `CacheService.consumeQuota` 도 자연 복구, rate limit(AI-SRV-013)은 그대로 in-memory 유지 — 강제 이전 안 함, 별도 다중화 필요해지면 `ThrottlerModule` storage 옵션만 교체). **(B) 큐**: `CoursesService.generate()`(B9 파이프라인)는 그대로 두고 BullMQ 로 감싸기만 함(로직 재구현 아님 → 큐 결과=기존 동기 결과가 코드 재사용으로 보장). 워커는 별도 프로세스로 안 빼고 같은 Nest 프로세스 in-process(concurrency 5) — 코스 계산 자체는 가벼워서(AI-SRV-004 실측 2-opt 수 ms) CPU 격리가 필요 없고, 목적은 외부 API 대기가 요청을 오래 안 붙잡는 것뿐이라 이걸로 충분. ① `POST /courses` 를 동기 201 에서 **202+jobId** 로 전환(프론트 미착수라 마이그레이션 비용 없음, 플로우차트 AI-BE-021/022 async 패턴에 부합), 기존 DTO 검증(AI-SRV-004 area 등)은 그대로 큐 진입 전에 걸림. ② `GET /courses/jobs/:jobId` 로 대기/실행중/완료/실패 상태+결과·실패사유 노출(라우트 등록을 `:id` 보다 먼저 둬서 경로 충돌 방지). ③ 재시도: AI-SRV-012 의 `retryable` 플래그를 재사용해 네트워크/타임아웃/5xx 등 일시 장애만 attempts(3)+지수 backoff(2s~)로 재시도, 그 외는 `UnrecoverableError` 로 즉시 종결(attempts 낭비 방지). ④ 중복 차단: (userId+정규화된 DTO) 해시를 jobId 로 써서 같은 요청이 **진행 중(waiting/active/delayed)일 때만** 새로 안 만들고 기존 job 안내 — 완료/실패(종료 상태)면 그 job 을 지우고 같은 jobId 로 다시 추가해 재생성 허용(코스 뽑은 뒤 같은 조건 재생성까지 막지 않음). Redis 장애 시 ioredis 기본 무한재시도로 요청이 영원히 안 붙잡히게 큐 호출에 5초 타임아웃→503(QUEUE_UNAVAILABLE) 전환. **검증**(`npm run queue:verify`, redis-memory-server 로 실제 redis-server 바이너리를 띄워 진짜 Nest HTTP 서버로 확인, 16/16 통과): `/health` redis:up+status:ok, 202+jobId 즉시 반환→대기→완료 전이 관찰, 큐 결과가 동기 직접호출과 필드셋·개수·algoVersion 동일(JSON 직렬화 기준 공정비교), retryable 실패 2회 후 재시도로 성공(attempts=3), 재시도 가치 없는 실패는 1회만에 즉시 실패, 진행 중 중복요청은 dedup(Course 1개만 생성) 후 완료되면 재생성 허용(Course 2개째 생성됨), 코스 작업 처리 중에도 `/health`·`/places/search` 빠르게 응답(안 막힘). 기존 회귀 무손상: `engine:verify`(AI-SRV-004, 202+폴링으로 전환해 13/13), `ratelimit:verify`(AI-SRV-013, 202 기대값 반영해 12/12), `resilience:verify`(서비스 레이어 직접호출이라 무변경, 18/18), `course:full`/`course:scenarios`(HTTP/큐를 안 거치는 순수함수 경로라 무변경) 전부 재확인 |
| **AI-SRV-007** 키관리 | ⚠️갭있음 | 환경변수 저장·미노출(로그 마스킹 포함, grep 0건 확인)·환경별 분리(JWT_SECRET 로컬/운영 해시 비교로 다름 확인) O, **키 교체 절차 문서 없음** → [갭#3](#갭-후속-목록-우선순위별-2026-07-31-검증) |
| **AI-SRV-012** 외부 API 장애·호출제한 대응 | ✅검증완료(2026-08-03) | 재검토 결과 타임아웃은 이미 있었음(8s, "명시적 타임아웃 없음"이라는 원 서술은 부정확) — 없던 건 재시도. `TourApiService`/`KakaoLocalService` 타임아웃 5s로 조정 + 최대 2회 재시도(지수 백오프 300/600ms, 네트워크·타임아웃·5xx만 대상). TourAPI 재시도까지 실패하면 `detail`/`search`/`nearby`/`areaBased` 가 place_cache(COM-DATA-004)로 폴백(`degraded:true`) — 카카오는 폴백 대상 아님(부분격리로 "카페 없이 완성"이 정책). `resolveKeyword()`의 안 캐치된 `places.search()` 호출(TourAPI 장애 시 코스 생성 전체 크래시 유발)도 이번에 같이 수정. B8(추천)·B9(코스)에 degraded 추적 + notice 문구 전파(코드 변경 없이 기존 `Course.notice`/`note` 필드 재사용). 일일 호출·에러 카운터는 Redis 미배포라 Postgres 소형 테이블로(`ExternalApiDailyStat`), `/health` 에 `externalApis` 스냅샷 노출. **검증**(`npm run resilience:verify`, 실제 서비스를 Nest 컨텍스트로 띄워 global.fetch 를 호스트별로 가로채 장애 시뮬레이션, 18/18 통과): TourAPI 완전 장애(+mustInclude 지정) 시 코스가 place_cache 로 생성되고 notice 표시, 카카오 장애 시 카페 0건이지만 코스는 완성되고 notice 표시, TourAPI 장애 시 search/detail 도 캐시 폴백, 타임아웃×재시도가 무한대기 없이 끝남(실측 15.9s), 일일 카운터·에러율 증가, 정상 상황 무회귀(코스 5곳·추천 8건, notice 없음) |
| **AI-SRV-013** 요청 제한·비정상 사용 차단 | ✅검증완료(2026-08-03) | 기존 rate limiting 전무 — 표준 라이브러리(`@nestjs/throttler`) in-memory 저장소(당시 Redis 미배포, 라이브러리 기본 Map)로 채택. **2026-08-03 AI-SRV-005 로 Redis 가 배포된 뒤에도 그대로 in-memory 유지**(결정) — 단일 EC2 인스턴스라 다중화 전엔 옮길 필요 없음, 필요해지면 `ThrottlerModule` storage 옵션만 Redis 구현체로 교체(가드/데코레이터 무변경). 전역 tier 2개(burst 2초/5회, default 60초/60회) — `generateKey`가 컨트롤러+핸들러별 키를 만들어 **엔드포인트마다 독립 카운터**. `AppThrottlerGuard`(전역)가 getTracker 를 오버라이드해 인증 사용자는 userId(Authorization 헤더 JWT 를 서명검증 없이 decode 만 해서 sub 추출 — 위조돼도 실제 인가는 JwtAuthGuard 가 별도 처리해 보안 구멍 아님), 비인증은 IP 기준으로 분리. `POST /courses`(생성)·`GET /recommend`·`GET /recommend/now`(TourAPI+카카오 다중 호출 유발)만 `@Throttle`로 더 빡빡하게(60초/15회+2초/3회). `/health`는 `@SkipThrottle({default:true,burst:true})`로 전면 예외, `/auth/*`는 burst 만 10회/2초로 완화(default 는 유지). `main.ts`에 `app.set('trust proxy', 1)` 추가(Caddy가 앱과 같은 호스트에서 정확히 한 홉 앞 — 없으면 X-Forwarded-For 무시되고 전체 트래픽이 프록시 사설 IP 한 버킷으로 묶임). 429 응답은 표준 에러 포맷에 `code:'RATE_LIMITED'`+`detail.retryAfterSec` 채우고 tier 이름 접미사 없는 표준 `Retry-After` 헤더 세팅. **실측 발견**: `@SkipThrottle()`을 인자 없이 쓰면 라이브러리 기본값이 `{default:true}`라 'burst' tier 는 그대로 걸려서 헬스체크가 5번째 요청부터 429 를 받는 걸 검증 중 확인 → tier 이름 전부 명시로 수정. **검증**(`npm run ratelimit:verify`, 실제 Nest HTTP 서버를 테스트 포트로 띄워 진짜 요청으로 확인, 12/12 통과): 일반 요청 버스트 초과 시 429+표준포맷+Retry-After+retryAfterSec, **코스 생성 정상 사용 빈도(3회, 700ms 간격)는 전부 통과(무회귀)**, 코스 생성 빠른 연타는 비용 유발 전용 한도에서 차단, **로그인 반복은 429 없이 통과**, **헬스체크 완전 예외(10회 전부 200)**, 서로 다른 X-Forwarded-For(IP A/B) 및 서로 다른 인증 사용자가 각각 독립 버킷으로 분리 확인 |
| **AI-SRV-014** 로그·모니터링 | ⚠️갭있음(부분해소) | 응답시간·requestId 추적 O. **③ 위치 로그 갭 ✅해소(2026-07-31, `f6b8602`)** — `maskSensitiveParams()`에 좌표키(lat/lng/x/y/mapX/mapY, 전체 키 이름 정확매칭) 소수점 2자리 절삭 추가, `/recommend/now`·카카오 Local·TourAPI nearby 실호출로 원본 정밀좌표 로그 0건 확인(절삭값만 남음), 시크릿 마스킹/응답시간/requestId 회귀 없음 확인. 실패율/최적화시간 집계 없음(원시 이벤트만) → [갭#6](#갭-후속-목록-우선순위별-2026-07-31-검증). 관리자 알림 전무 → [갭#5](#갭-후속-목록-우선순위별-2026-07-31-검증) |
| **AI-SRV-015** 백업·복구 | ⚠️갭있음 | 정기백업(cron 일 1회)·보관기간(S3 14일)·암호화(SSE-AES256)·복구절차 문서화 O. **테스트복구가 2026-07-28 1회성**, 정기 스케줄 없음 → [갭#7](#갭-후속-목록-우선순위별-2026-07-31-검증) |
| **AI-SRV-016** 접근보안 | ⚠️갭있음 | 소유권검사(404)·관리자권한(`AdminGuard`)·전송암호화+JWT O. **비정상접근 전용 로그 없음**(IP 미기록, 401/403이 일반 에러로그에만 포함) → [갭#8](#갭-후속-목록-우선순위별-2026-07-31-검증) |
| **COM-BE-001** 가입·로그인 | ✅검증완료 | 가입·로그인·토큰 재발급 O. **로그아웃 ✅해소(2026-08-02, `71950d8`)** — `POST /auth/logout`(tokenVersion 기반) → [갭#9](#갭-후속-목록-우선순위별-2026-07-31-검증) |
| **COM-BE-002** 프로필 | ✅검증완료 | `GET /users/me`·`PATCH /users/me`(닉네임)·`PUT /users/me/profile` — User 본체+UserProfile 조회·수정 O(2026-08-02, `20192a3`) |
| **COM-BE-003** 동의 관리 | ✅검증완료 | 가입 시 최초 동의 기록 O. **조회/변경/이력 ✅해소(2026-08-02, `20192a3`)** — `GET/PATCH /users/me/agreements`·`GET /users/me/agreements/history`, 필수 약관 철회는 400 거부 → [갭#10](#갭-후속-목록-우선순위별-2026-07-31-검증) |
| **COM-BE-004** 공통 장소검색 | ✅충족(기준 문구 조정 필요) | **결정됨(2026-08-02)**: AI(코스생성, `courses.service.ts`)와 여행기록이 공통 `PlacesService` 게이트웨이 + 동일 contentid 로 같은 장소 데이터를 참조 — 이 정도로 "공유" 의도는 충족됨. 여행기록(`trips.service.ts`)이 좌표기반 `nearby()`만 쓰고 키워드검색(`search()`)을 안 쓰는 건 자동매칭이 애초에 좌표 기반인 설계라 정상 — "동일 검색 API 사용"이라는 완료기준 문구 자체가 이 설계와 안 맞아서 조정 필요(예: "공통 게이트웨이 공유"로 재정의) → [갭#11](#갭-후속-목록-우선순위별-2026-07-31-검증) |
| **COM-BE-005** 공통 오류응답 | ✅검증완료 | `AllExceptionsFilter` — 전 예외 `{error:{code,message,detail}}` 통일 |
| **COM-DATA-001** 사용자 구조 | ✅검증완료 | id·닉네임·가입상태·생성일 O. **수정일 ✅해소(2026-08-02, `71950d8`/`20192a3`)** — `User.updatedAt`(`@updatedAt`) 추가 + `PATCH /users/me`로 닉네임 수정 시 갱신 확인 → [갭#12](#갭-후속-목록-우선순위별-2026-07-31-검증) |
| **COM-DATA-002** 동의 데이터 | ✅검증완료 | 데이터 구조(docType: terms/privacy/age14/location/marketing/push/taste) 항목 커버 O. **조회 API ✅해소(2026-08-02, `20192a3`)** — COM-BE-003과 동일 API로 해소 → [갭#13](#갭-후속-목록-우선순위별-2026-07-31-검증) |
| **COM-DATA-003** 지역 코드 표준화 | ✅검증완료(2026-08-03) | TourAPI `areaCode`/`sigunguCode` 는 그대로 두고(기존 추천/코스 로직 무변경, 점진 이관), 합성 canonical ID(`areaCode*100+sigunguCode`) 기반 `Region`/`RegionAlias`(둘 다 additive) 신설 + `RegionsService.resolveRegion()`(TourAPI코드\|자유텍스트 → 내부 ID). 행정 정식명은 시드 시 자동 alias 생성, 관광 비행정 지명(묵호·황리단길 등)은 수동 큐레이션. **검증**(`npm run regions:seed` → `regions:verify`, 6/6 통과): "강릉"/TourAPI(32,1)/"강릉시" 전부 동일 ID(3201) 확인, "묵호"→동해시(3203), "황리단길"→경주시(3502) 별칭 흡수 확인, 존재하지 않는 입력 → 404 `REGION_NOT_FOUND` 확인, 시군구→시도(강릉시→강원)·시도→시군구(강원→18개) 양방향 집계 확인. 시드는 시도 17개 전부 + 강원·경북 시군구만 우선(나머지 시군구는 후속 [갭#16](#갭-후속-목록-우선순위별-2026-07-31-검증)), 오타·유사표기 매칭은 범위 밖([갭#15](#갭-후속-목록-우선순위별-2026-07-31-검증)) |
| **COM-DATA-004** 공통 장소 데이터 구조 | ✅검증완료(2026-08-03) | 기존 `PlaceCache` 스키마(장소ID·명·주소·위경도·TourAPI cat·source 는 이미 있었으나 **적재 경로가 전무**함을 확인)에 `regionId`·`placeType`만 additive 추가. place_id 는 새 포맷 도입 없이 **기존에 이미 쓰이던 관례를 그대로 표준화** — TourAPI 는 원본 contentid(TripItem.placeContentId/Course.items/SavedPlace.contentId 에 이미 이 값으로 저장돼 있음), 카카오는 courses.service.ts 가 이미 쓰던 `kakao_{id}` 접두. 여행기록(TripItem, `nearby()`)과 AI(코스/추천, `search()`/`areaBased()`)는 원래도 같은 TourAPI raw contentid 를 그대로 통과시켜서 "같은 place_id" 자체는 이미 성립돼 있었음 — 진짜 갭은 그 값을 캐싱해서 재사용하는 인프라 부재였음. `PlacesService`(nearby/search/areaBased/detail/kakaoNearby) 레벨에 `PlaceCacheService` write-through 훅을 추가해 지나가는 요청마다 PlaceCache 에 upsert(정기 대량 배치는 AI-SRV-008 몫, 범위 밖). regionId 는 TourAPI area/sigungu 코드 우선, 비어있으면(데이터 결손) 좌표 최근접 폴백 — 카카오는 주소 앞 토큰(시군구→시도) 매칭 후 좌표 폴백. **검증**(`npm run places:verify`, 11/11 통과, 실제 `PlacesService`를 Nest 컨텍스트로 띄워 실행): nearby·search 두 경로 모두 경포호수광장(contentid=3454461)에 대해 동일 place_id로 PlaceCache 적재 확인, regionId=강릉시(3201) 연결+Region 조회 확인, area/sigungu 코드가 실제로 공백인 사례("강릉 경포대")도 좌표 폴백으로 regionId 채워짐 확인, TourAPI·카카오 place_id 네임스페이스 비충돌 확인, 카카오 장소도 주소 파싱으로 regionId 연결 확인. 실 HTTP(`POST /courses`·`GET /recommend`) 스모크로 기존 추천/코스 무회귀 확인(PlaceCache 91건 실적재 관찰). 취향 category/moods 는 손 안 댐(적재 시점 분류는 AI-SRV-008 몫) |

---

## ⬜ 미완료 / 다음 (태스크 후보)

| 항목 | 비고 |
| --- | --- |
| **AI-SRV-003** 관광데이터 정기수집 스케줄러 | data.go.kr 운영계정 전환(일 1,000건 한도 상향) 신청·승인 대기 — [03_TODO.md](./03_TODO.md) 1-1/1-4 |
| QA Tier-2 (mood 커버리지) | 사용자 제시 항목 — 상세 근거는 별도 태스크 착수 시 정의 |
| QA Tier-3 결정 (지역단위·취향 카테고리) | 사용자 제시 항목 — 상세 근거는 별도 태스크 착수 시 정의 |
| `prisma migrate` 전환 | 현재 `prisma db push`(스키마 동기화만, 마이그레이션 이력 없음) — 실데이터 축적 전에 전환 권장, [08_DEPLOYMENT.md](./08_DEPLOYMENT.md). **이 전환 시점에 DB 레벨 FK(`@relation`)도 함께 도입하기로 결정(2026-08-02, [갭#1](#갭-후속-목록-우선순위별-2026-07-31-검증))** |
| 카카오 로그인 실토큰 e2e | **출시 전 필수 검증 게이트** — Redirect URI 등록 + 실계정 로그인 동의 필요, 프론트 카카오 로그인 연동 시점에 실행 — [07_NEXT_STEPS.md](./07_NEXT_STEPS.md) A-3 |
| `place_cache` 연결 | 상세 DB 미러 적재(현재 요청 시점 즉석 계산) → 추천 축 영속화·TourAPI 쿼터 절감 — B2/B4/B8 잔여 |
| 프론트 연동 (CORS·테스트계정) | `CORS_ORIGINS` env로 실제 프론트 도메인 등록 필요(현재 로컬 개발 포트만 기본 허용), 프론트엔드는 별도 담당 |

---

## 갭 후속 목록 (우선순위별, 2026-07-31 검증)

> 코드 미수정 — 검증으로만 발견된 갭. 각 태스크 착수 시 여기서부터 갱신.

### 🔴 프라이버시 — 최우선
- **#4 AI-SRV-014-gap-location-leak** — ✅해소(2026-07-31, `f6b8602`): `maskSensitiveParams()`에 좌표키(lat/lng/x/y/mapX/mapY, 전체 키 이름 정확매칭) 처리 추가 — 소수점 2자리(≈1.1km, 시/구 단위) 절삭한 사본만 로그에 남기고 실제 API 호출용 원본 파라미터는 무변경. `summarizeErrorDetail()`에도 방어적으로 동일 패턴 반영. **검증**: `/recommend/now`(사용자 실시간 위치)·카카오 Local·TourAPI nearby를 distinctive 정밀좌표(`37.556789`/`127.987654`)로 실호출 → EC2 로그 전체 grep 결과 원본 정밀좌표 **0건**, 절삭값(`37.56`/`127.99`)만 노출 확인. 시크릿 마스킹(TOUR_API_KEY/KAKAO_REST_KEY/JWT_SECRET/POSTGRES_PASSWORD 0건)·응답시간·requestId 회귀 없음.

### 🟡 완료기준 충족용 — API 표면 자체가 없음
- **#9 COM-BE-001-gap-logout** — ✅해소(2026-08-02, `71950d8`): `User.tokenVersion`(Int, additive) 추가 → refresh 토큰에 `ver` 클레임으로 심고, `POST /auth/logout`이 tokenVersion 을 +1 해서 그때까지 발급된 refresh 전부(모든 기기) 무효화. `refresh()`가 이제 User 를 조회해서 ver 대조 + `deletedAt`/`status` 확인까지 함(기존엔 서명만 검증하고 바로 재발급해서 **탈퇴 계정의 refresh 로도 재발급이 계속 되던 별도 구멍**도 같이 닫음). **검증**: 신규 테스트 계정으로 로그인→로그아웃→같은 refresh 재발급 시도 401(`TOKEN_REVOKED`), 로그아웃 전 재발급은 정상 200 확인. 탈퇴 계정의 refresh 로 재발급 시도 401(`INVALID_TOKEN`) 확인(신규 회귀 케이스).
- **#10 COM-BE-003-gap-agreement-api** — ✅해소(2026-08-02, `20192a3`): `UserAgreement`가 원래 (userId, docType) unique 제약이 없어 append 가능한 구조였음을 확인하고, `GET /users/me/agreements`(docType 별 최신 row), `PATCH /users/me/agreements`(항상 새 row insert, update 아님 — PIPA 이력 보존), `GET /users/me/agreements/history`(전체 이력) 추가. 필수 약관(terms/privacy/age14) 철회 시도는 `AGREEMENT_REQUIRED_CANNOT_WITHDRAW` 400 으로 거부, 선택 약관(location/marketing/push/taste)만 철회 가능. **검증**: 신규 테스트 계정으로 필수 약관 철회 400 확인, 선택 약관(marketing) true→false→true→false 반복 변경 후 이력에 4개 row(값 변화 포함) 전부 남는 것 확인, 현재 상태 조회는 최신 row 만 정확히 반영됨을 확인.
- **#12 COM-DATA-001-gap-updatedat** — ✅해소(2026-08-02, `71950d8`/`20192a3`): `User.updatedAt`(`@default(now()) @updatedAt`, additive) 추가 + `PATCH /users/me`로 닉네임 수정 경로 신설(기존 `PUT /users/me/profile`은 `UserProfile`만 다뤄 User 필드를 못 바꿨음). **검증**: 닉네임 변경 요청 후 응답의 `updatedAt`이 갱신됨을 확인.
- **#13 COM-DATA-002-gap-history-access** — ✅해소(2026-08-02, `20192a3`): #10과 동일 API(`GET /users/me/agreements`·`/history`)로 조회 경로 확보.

**계정삭제 purge 회귀(2026-08-02 확인)**: 신규 테스트 계정으로 위 시나리오(로그아웃·동의변경·닉네임변경) 수행 후 `DELETE /users/me` 호출 → DB 직접 조회로 `userAgreement` 0건(이력 포함 전체 purge), `userProfile` null, `User`는 tombstone(email/nickname 비식별화, `status=deleted`, `deletedAt` 설정) 확인. `tokenVersion`/`updatedAt`은 별도 purge 로직 없이 User row 자체가 tombstone 업데이트되며 자연히 처리됨 — `AccountService` 코드 변경 불필요.

### 🟢 운영 강화 — 있으면 좋음, 지금 당장 기능 결함은 아님
- **#2 AI-SRV-003-gap-monitoring**: DB 연결수·쿼리성능 모니터링 없음.
- **#3 AI-SRV-007-gap-rotation**: 키 교체 절차 미문서화.
- **#5 AI-SRV-014-gap-alerting**: 임계치 초과 관리자 알림(Slack/webhook 등) 미구현.
- **#6 AI-SRV-014-gap-failrate**: 실패율/최적화시간 집계 지표 없음(원시 이벤트 로그만).
- **#7 AI-SRV-015-gap-recurring-restore**: 테스트 복구가 1회성(2026-07-28)일 뿐 정기 스케줄 없음.
- **#8 AI-SRV-016-gap-anomaly-log**: 비정상접근 특화 로그 없음(IP 미기록, 반복실패 탐지·전용 알림 없음).
- **#14 AI-SRV-003-gap-fk-purge-regression**: FK 도입 결정(#1) 후속 — DB 레벨 FK가 `prisma migrate` 전환 전까지 없는 동안의 안전판. 스키마의 실질적 참조관계(userId 등 스칼라 FK로 다른 테이블을 가리키는 컬럼 전체)와 `AccountService.deleteAccount()`의 purge 대상 테이블 목록을 대조하는 회귀 테스트 추가 필요 — 새 테이블에 참조 컬럼을 추가했는데 purge 목록엔 안 넣는 실수를 코드 리뷰가 아니라 테스트로 잡기 위함.
- **#15 COM-DATA-003-gap-fuzzy-match(v2)**: `RegionsService.resolveRegion()`은 현재 규칙 기반 정규화(공백 제거)까지만 지원 — 오타·유사 표기(예: "강릉시" 대신 "강능시")까지 흡수하는 fuzzy 매칭은 범위 밖으로 명확히 미룸. 필요해지면 별도 유사도 알고리즘(편집거리 등) 도입 검토.
- **#16 COM-DATA-003-gap-full-sigungu-seed**: 현재 시군구 시드는 강원·경북 두 지역만(검증 시나리오 커버 목적) — 미팅에서 "시군구 단위로 집계/추천한다"로 결정되면 전국 15개 시도의 나머지 시군구도 `region-seed-data.ts`에 채워서 `regions:seed` 재실행.

### 🔵 설계 판단 필요 — 단순 미구현이 아니라 방향 결정 필요
- **#1 AI-SRV-003-gap-fk** — 🔵결정됨(2026-08-02): 외래키(`@relation`) 스키마 전체 0건 — B1 설계 당시 "스칼라 필드로 유지, 각 모듈 구현 시 점진 추가"로 명시됐으나(`schema.prisma:4`) 실제로 추가된 적 없음. **당장은 스칼라 FK 정책을 유지(앱 레벨 무결성)하고, DB 레벨 FK는 `prisma migrate` 전환 시점에 함께 도입한다.** 그 전까지의 안전판으로 "스키마 vs 계정삭제 purge" 대조 회귀 테스트를 후속 등록([갭#14](#갭-후속-목록-우선순위별-2026-07-31-검증)) — 새 테이블이 추가될 때 FK도 없고 purge 목록에도 안 들어가는 이중 누락을 막기 위함(과거 `Course`/`CourseEvent`/`BehaviorLog` purge 누락 사례, `COM-SRV-004` 참고). 코드 변경 없음(결정·문서화만).
- **#11 COM-BE-004-gap-shared-search** — 🔵결정됨(2026-08-02): 여행기록이 좌표기반 자동매칭이라 키워드검색을 안 쓰는 건 설계상 정상이고, 여행기록과 AI(코스생성)는 이미 공통 `PlacesService` 게이트웨이 + 동일 contentid 로 같은 장소 데이터를 참조하고 있어 "공유" 의도 자체는 충족된 것으로 판단. **완료기준 문구("여행기록+AI가 동일 검색 API 사용")가 이 설계와 안 맞았을 뿐** — 기준 문구를 "공통 게이트웨이 공유"로 재정의하는 쪽으로 정리(여행기록에 키워드검색을 새로 추가하는 방향은 채택 안 함). 코드 변경 없음(결정·문서화만).

---

## 베이스라인

`baseline-com-srv-2026-07-31` 태그 — COM-SRV-001~005(서버 기반 태스크) 완료 + AI 추천/코스 엔진(B8/B9)·카카오 연동·AWS 배포/HTTPS 포함 시점. 이 태그 이후로는 태스크 단위 개발이 이 문서 갱신과 함께 진행된다.
