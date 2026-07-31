# Triplog 백엔드 빌드 현황

> 기준일: 2026-07-29(B1~B9 기준) · 대상: `triplog/backend/` (NestJS)
> **전체 완료/미완료 현황의 단일 진실 소스는 [00_STATUS.md](./00_STATUS.md)** — 이 문서는 B1~B9 기능 구현의 세부 이력·검증 근거를 남기는 용도. COM-SRV(서버 기반 인프라: 환경분리·HTTPS·로깅·계정삭제 purge 등)는 00_STATUS 참고.
> 한 줄 요약: **핵심 백엔드 B1~B9 완료 + AWS 배포 완료(2026-07-28) + 카카오 Local·로그인 연동 완료(2026-07-29) + HTTPS·로깅/관측·계정삭제 purge 완전화 완료(2026-07-31, [00_STATUS.md](./00_STATUS.md)).** B8은 블랭크 유저 반영까지, B9는 5케이스 실측 검증 + `CourseController` API 노출 + 카카오 카페·맛집 레인 부활까지 끝남. 미디어 큐잉은 그대로 대기.
> 관련: 실행 투두 [03_TODO](./03_TODO.md) · 설계 [04_BACKEND_DESIGN](./04_BACKEND_DESIGN.md) · 결정 [planning/00_OVERVIEW §8](./planning/00_OVERVIEW.md) · 태깅 [06_TAGGING_SCHEME](./06_TAGGING_SCHEME.md)

---

## 0. ▶ 다음 세션 재개 지점 (여기부터 읽기)

**현재 상태 (2026-07-29)**
- ✅ 백엔드 **B1~B8 완료·실검증** (스캐폴딩·TourAPI·인증·여행기록·미디어·피드/소셜·모더레이션·추천) — §2
- ✅ **B8 블랭크 유저 반영 + docs repo 이전** — `GET /recommend`(홈 선제 추천) 대상으로 ① theme 미설정 시 0.5 중립 통일 ② 소프트 온보딩(`?styles=`) ③ 완전 blank 시 대표성(TourAPI 원순서)+진행축제+계절매칭 폴백 구현·로컬 e2e 실검증(§2 B8 노트). `docs/`도 `triplog/`(버전관리 밖) → `backend/docs/`(이 repo 안)로 이전해 코드와 함께 이력 추적
- ✅ **B9(여행 코스 생성) 완료·API 노출(2026-07-28)** — 스키마 + Stage0~5(콜드스타트·분류·점수화·라우팅·다일차 조립) + `CourseController`(`POST /courses`·`GET /courses/mine`·`GET /courses/:id`·`POST /courses/:id/events`). 5케이스 실측 검증 중 버그 2건(`filterByRadius` 미연결, `splitIntoDays` 불균형) 발견·수정(§2 B9 노트)
- ✅ **다축 태깅 규칙 구현** ([06_TAGGING_SCHEME](./06_TAGGING_SCHEME.md) → `recommend/tag-rules.ts`) — 실 TourAPI 검증
- ✅ **GitHub 원격 연결** — `github.com/dam-gil/backend` (`triplog/backend/` = repo 루트)
- ✅ **앱스토어 게이트 충족** — 신고·차단·문의·계정삭제(§11 체크리스트 5~10 서버측 완료)
- ✅ **AWS 배포 완료(2026-07-28)** — EC2(t4g.small, ap-northeast-2) 단일 인스턴스, Docker Compose(앱+실 PostgreSQL). 일일 DB 백업(S3, IAM 역할)+복원 리허설 완료. 공용 URL `http://43.201.230.238`, 상세·한계는 [08_DEPLOYMENT.md](./08_DEPLOYMENT.md). CI는 없음(rsync 수동 배포)
- ✅ **카카오 Local·로그인 연동 완료(2026-07-29)** — REST 키 입력 + 카카오 콘솔에서 OPEN_MAP_AND_LOCAL·카카오 로그인 두 제품 모두 활성화 확인 후 진행. `isExcludedCandidate` source-aware 리팩터(결정 S-5) + 카카오 카페·맛집 후보 수집(anchor/centroid 좌표 기준, 결정 S-3) + cafe/food 레인 부활(무드 유사도 개인화, 결정 S-2) + `POST /auth/kakao`(에러 경로만 검증, 실토큰 e2e는 07_NEXT_STEPS A-3 게이트로 이관). 5케이스 회귀 + `course:scenarios` before/after 동일 확인(§2 카카오 연동 구현 노트)
- ✅ **HTTPS·로깅/관측·계정삭제 purge 완전화 완료(2026-07-31)** — 상세는 [00_STATUS.md](./00_STATUS.md)(COM-SRV-001~005). ① `dam-gil.duckdns.org` Caddy 자동 HTTPS ② 요청/외부API/에러 구조화 로깅(마스킹 포함) ③ 계정삭제 purge에서 누락돼 있던 `Course`/`CourseEvent`/`BehaviorLog` 추가 — 전부 EC2 라이브 검증 완료

**바로 이어서 할 수 있는 것 (택1)**
| 옵션 | 내용 | 선행조건 | 추천 |
| --- | --- | --- | --- |
| 미디어 BullMQ 큐잉 | 인라인 인코딩 → durable 큐 전환 | Redis 기동 | 운영 전 필수 |
| `place_cache` 미러 적재 | 상세 DB 미러(B2 잔여) → 추천 축 영속화·쿼터 절감 | DB | 추천 규모화 시 |
| `pop`(인기) 축 SavedPlace 연동 | 찜 데이터 쌓이기 전엔 효과 0이라 계속 보류 | SavedPlace 데이터 축적 | 데이터 쌓인 뒤 |
| 카카오 로그인 실토큰 e2e | Redirect URI 등록 + 실계정 로그인 동의 필요 | 프론트 카카오 로그인 연동 시점 | **출시 전 필수 검증 게이트**(07_NEXT_STEPS A-3) |
| 배포/CI | GitHub Actions 등 자동배포 파이프라인(배포 자체는 완료, CI만 없음) | 인프라 | 통합 데모 전 |

> **오해 방지 노트**: 지금 코스에 카페·맛집이 안 나온다면 카카오 연동 전 스냅샷을 보고 있는 것이다. 2026-07-29부로 카카오 Local 소스 카페·맛집이 코스에 들어오며(결정 S-2/S-3), 무드 유사도로 개인화된다. TourAPI 카페·맛집(39)은 여전히 데이터 품질 문제로 제외(결정 S-3), 숙박(32)은 소스 불문 영구 제외(결정 S-1) — 결정 로그: [planning/00_OVERVIEW.md §8](./planning/00_OVERVIEW.md).

**재개 시 첫 명령 (로컬 기동)**
```bash
cd triplog/backend && npm install
node scripts/dev-db.mjs &   # :5432 PGlite
node scripts/dev-s3.mjs &   # :9000 s3rver
npm run db:push && npm run start:dev   # :3100 → 확인: curl localhost:3100/health
```

**B9 시나리오 회귀 확인**: `npm run course:scenarios` → `data/course-scenarios.json` 편집만으로 시나리오 추가, 결과는 `outputs/results/course_scenarios.json`.

**대기 중 액션(사용자)**: 없음 — 카카오 REST 키 입력·제품 활성화·연동 모두 완료(2026-07-29). 다음 액션은 위 표 참고.

---

## 1. 지금 살아있는 것 (핵심 루프)

```
회원가입/JWT ─▶ 여행 Start ─▶ 영상 업로드(presigned)→인코딩→ready
                    │
                    ├─▶ 기록 추가 시 촬영위치 → 관광지 자동 태깅(TourAPI)
                    │
                    └─▶ 타임라인(촬영시각순) ─▶ END ─▶ 공개범위 설정
```

인증·여행기록·위치 자동매칭·미디어 파이프라인이 **하나의 흐름으로 서버에서 동작**한다. 전부 실 DB·실 API·실 영상으로 검증됨.

---

## 2. 완료 단계 (B1~B5)

| 단계 | 내용 | 상태 | 검증 근거 |
| --- | --- | --- | --- |
| **B1 스캐폴딩** | NestJS+Prisma+`/health`, 전역 프리픽스 `/api/v1`, 표준 에러 필터 | ✅ | 부팅·`/health` 200 |
| **B2 TourAPI 연동** | 프로토타입 로직 이식, Redis 캐시(폴백)·쿼터, `/places·/festivals·/courses·/meta` | ✅ | 라이브: nearby 116·검색 12·축제 493·상세 병합 |
| **B3 인증·약관** | 이메일 가입/로그인/JWT, 프로필, 계정삭제, **약관동의 이력** | ✅ | DB e2e: 가입→로그인→me→프로필→삭제→차단 |
| **B4 여행세션·기록** | `/trips` Start/END/타임라인/삭제, **위치 자동 장소매칭** | ✅ | DB e2e: 경포대 좌표→"초당두부"(73.9m) 매칭 |
| **B5 미디어** | presigned 업로드→ffmpeg 트랜스코딩+썸네일→ready, 3~5초 검증 | ✅ | 실영상: 4초→ready(썸네일+재생URL), 10초→failed |
| **B6 피드·소셜** | 개인/공개 피드, 좋아요 토글·댓글·장소 찜, 공개범위+양방향 차단 강제 | ✅ | DB e2e(2계정): 공개피드 노출·닉네임 조인·liked 플래그·좋아요/댓글 카운트·본인만 삭제(403)·차단 시 404+피드 제외 |
| **B7 모더레이션** | 신고(상태머신)·차단·문의 + 계정·데이터 하드삭제(S3 포함) | ✅ | DB e2e(3계정): 차단 멱등/자기차단400/피드제외·신고 중복방지/허수404·운영자게이트403·상태머신(open→reviewing→resolved, 역전이409)·계정삭제 시 콘텐츠 purge+남의여행 좋아요카운트 보정+신고 분리보관 |
| **B8 추천** | 다축 규칙 점수기(테마·지역·동행·계절·시간·접근·비용·인기) + 코스 다양성 + 이유 + 행동로그 | ✅ | 실 TourAPI: 경북 선호→팔공산·낙동강 코스(레인 균형+이유), `/recommend/now`(경주 좌표→근접순+야간매칭+근처축제), `/behaviors` 적재. **TourAPI 음식점·카페(39)·숙박(32)는 계속 추천 범위 밖**(TourAPI 소스 데이터 품질 문제·숙박은 예약 결정 영역 — 결정 S-1/S-3). `GET /recommend`(B8 홈 추천)는 이번 카카오 연동 범위 밖 — 카페·맛집 부활은 B9 코스 생성에만 적용 |
| **B9 코스 생성** | Stage0(콜드스타트 지역유사도)~Stage5(코스 조립) 로직 + 이동수단별 라우팅/반경 + `CourseController` API + 카카오 카페·맛집 레인 | ✅ 완료 | 시나리오 스크립트 검증(2026-07-27) + 5케이스 실측 검증·API e2e(2026-07-28) + 카카오 연동 후 5케이스 회귀 재검증·신규 케이스 확인(2026-07-29, §2 카카오 연동 구현 노트). `pop` 축(SavedPlace 찜 데이터 축적 전) 만 의도적 보류로 남음 |

세부 체크리스트는 [03_TODO.md](./03_TODO.md) 참고.

### B8 구현 노트 (2026-07-16)
- **모듈:** `modules/recommend` — `tag-rules.ts`(축 파생 규칙+매칭 헬퍼, 순수함수), `recommend.service`(후보수집→점수→보정→코스), `recommend.controller`.
- **핵심 결정 — 축을 후보에서 실시간 파생:** `place_cache` 미적재 상태라 축 컬럼 대신 TourAPI 후보의 `cat2/cat3/contenttypeid` 로 `deriveAxesFromCategory`(Group A) 즉석 계산. **place_cache 미러 적재(B2 잔여)가 붙으면 같은 순수함수를 upsert 시점으로 옮기면 됨** — dead schema 회피.
- **2패스 스코어링:** Group A(테마·지역·동행·계절·인기)로 전체 후보 점수 → **상위 5곳만** `detailIntro2`(경량 `places.intro`) 로 시간대·비용·접근 보정(쿼터 절약, 06 §5).
- **후보 수집:** `areaBasedList2`(관광지12·문화14, 최대 2개 지역) 로 혼합 수집. `/recommend/now` 는 `locationBasedList2` 근접(유형 무필터 응답에서 음식점 39 는 후처리로 제외) + `searchFestival2`.
- **코스 다양성:** 레인(sight/culture/festival) 라운드로빈 인터리브 + 같은 cat2 연속 회피. **음식점·카페(39)·숙박(32)는 2026-07-21·22 결정으로 후보 수집 단계에서 제외** — "식사·카페·볼거리 균형"(02_AI §5, 구 방침)은 **잠정 보류**(폐기 아님, 결정 S-4). 숙박은 코스에서 영구 제외(결정 S-1, 예약 결정 영역이라 코스 스톱이 아님)이지만, 카페·맛집은 카카오 Local 연동 시 소스 인지형 필터 + 개인화 레인으로 부활 예정(결정 S-2/S-3/S-5) — 숙박 제외 사유는 음식점과 별개라 `course-score.ts` 주석에 구분해 남겨둠.
- **가중치(06 §5, 합 1.0):** theme .30·region .20·companion .12·season .10·time .08·access .10·budget .05·pop .05. 인기는 커뮤니티 `SavedPlace` 찜수 정규화.
- **LLM 없음(환각 방지):** 후보는 100% TourAPI, 이유 문구는 매칭된 축에서 규칙 조립. 행동로그(`/behaviors`)는 **수집만**(2단계 학습형 대비).

### B8 블랭크 유저 반영 (2026-07-28)
B9 설계 논의 중 확정된 결정 3개를 `GET /recommend`(홈 선제 추천)에 반영. `/recommend/now`는 근접도가 항상 실신호로 존재해 동일 문제가 없어 변경 없음.
1. **중립 축 통일(버그 수정)**: `themeMatch()`가 미설정 시 0점(감점)이던 것을 다른 축(companion/time/access/budget)과 동일하게 0.5 중립으로 통일. 부작용으로 `buildReason()`의 "취향과 맞아요" 문구가 중립값에도 걸리던 문제를 `hasThemeSignal` 가드로 별도 수정(안 그러면 blank 유저에게도 매번 "취향과 잘 맞아요"가 붙음).
2. **소프트 온보딩**: `GET /recommend?styles=자연,역사` — 저장 프로필 없이 요청 파라미터로 넘긴 스타일을 `profile.travelStyles`와 합쳐 theme 신호로 사용(`RecommendQueryDto.styles`, 콤마구분).
3. **완전 blank 홈 폴백**: `userThemes` 비어있음 + `companion` 미설정 + `wishAreas` 없음 → `isBlank=true` → ① 후보 수집에 진행 축제(15) 포함 ② `pop`(SavedPlace 찜수, 신규 앱이라 거의 0)을 신뢰하는 대신 TourAPI `arrange=P` 원 순서 기반 대표성 점수(`repScore = 1 - idx/items.length`)로 대체. 응답 `context.blankFallback`로 노출.

**검증(로컬 e2e, PGlite)**: 신규가입 blank 유저로 `GET /recommend?area=35` → `blankFallback:true`, 전부 "취향과 맞아요" 오분류 없이 계절/대표성 기반 이유로 응답 확인(예: 장각폭포 "여름에 가기 좋아요", 나머지 "이 지역 인기 장소예요"). 같은 유저에 `styles=역사` 추가 시 `blankFallback:false`로 전환되고 매칭 후보만 "취향(자연·역사)과 잘 맞아요"로 정확히 갈리는 것 확인. 진행 축제 병합 코드경로는 확인했으나 테스트 시점(2026-07-28) 샘플 지역에 today-exact 축제가 0건이라 축제 랭킹 자체는 미관측(`/recommend/now`에서는 동일 로직으로 실제 축제 랭킹 확인됨 — 경주국가유산야행 등).
**주의**: PGlite e2e 중 오래 떠 있던 서버/DB 프로세스에 새 커넥션을 물리면 prepared-statement 오염(`"sN" already exists`)이 남 — 이번 검증도 서버+`dev-db.mjs` 둘 다 재기동해서 우회함(서버만 재기동으론 안 풀릴 수 있음, PGlite가 단일 공유 커넥션이라 dev-db 프로세스 쪽 상태가 원인일 수 있음).

### B9 구현 노트 (2026-07-28, 진행 중)
- **스키마**: `Course`(다일차 코스, `items: [{contentId, day, order, pinned, reason}]`) · `CourseEvent`(shown/saved/edited/place_removed 행동로그) · `RegionProfile`(Stage0 지역 특성벡터, 코사인 유사도용) · `RegionSimilarityOverride`(결정 M — 지리적으론 안 붙어있지만 성격이 비슷한 지역 쌍 수동 지정).
- **Stage2 분류** (`tag-rules.ts`): 기존 theme/activity/setting 축 위에 투영해서 파생(결정 Q) — 별도 태깅 파이프라인을 새로 만들지 않음. `Category`(자연/역사문화/액티비티/힐링, 단일) + `Mood`(조용한/북적이는/로컬/핫플/인스타감성/전통적/자연친화, 다중) + `classifyPlace()`. place_cache 미러 붙기 전까진 요청 시점 계산(결정 J, B8과 동일 패턴).
- **Stage3 점수화** (`course-score.ts`): 선형가중합(결정 H) — theme .28·mood .22·region .18·pop .12·time .10·season .10. `cosineSim()`은 영벡터(신호 없음) 입력 시 0.5 중립 반환(감점 아님) — B9 전용 축(mood/region 유사도)에 적용. B8의 `themeMatch`도 동일 원칙으로 중립 통일됨(§B8 블랭크 유저 반영) — B9 Stage3는 자체 가중합이라 별도 재사용은 안 함.
- **이동수단별 라우팅** (`course-router.ts`, `course.config.ts` 결정 N): `car`(장소간 25km·일일 60km) vs `transit`(5km·15km) 고정 반경 상수. mustIncludeIds 앵커 지원.
- **다일차 조립** (`course-assembly.ts`): dayCluster 반경 기준으로 일자 분할.
- **콜드스타트** (`region-similarity.ts`, `course.config.ts`): `dataScore = 여행기록수·1 + 저장코스수·2`(저장 코스가 더 강한 신호로 가정)가 임계(5) 미만이면 콜드스타트 판정 → 코사인 유사도 ≥0.6(`REGION_SIMILARITY_MIN`)인 유사 지역이 있으면 그 지역 기록을 **별도 병기**(목표 지역을 대체하지 않음, 요청 지역 코스는 정상 생성).
- **B8 정합화 fix**: `recommend.service.ts`의 `lane()`/`interleave()`에 하드코딩돼 있던 음식점(39)/카페 제외 로직을 `tag-rules.ts`의 `isExcludedCandidate()` 단일 기준으로 통합(호출부마다 필터 재구현 시 하나만 빠뜨려도 정책이 새는 문제 방지). `STYLE_SYNONYMS`에서도 맛집/감성카페/카페 항목 제거(제외 정책상 해당 theme을 가질 후보가 없어 항상 미매칭이었음) — **온보딩 UI(프론트)의 travelStyles 옵션 목록에서도 맛집/카페 항목 제거 필요**(미반영).
- **검증 방식**: `scripts/try-course-score.ts`/`try-course-full.ts`(CLI 플래그, 1회성/DB저장) + `scripts/try-course-ui.ts`(수동 확인) + `scripts/try-course-scenarios.ts`(다중 시나리오 회귀 — `data/course-scenarios.json` 편집만으로 시나리오 추가, 결과는 `outputs/results/course_scenarios.json`).
- **검증 5케이스 실측 완료(2026-07-28)** — `npm run course:full`로 각 케이스 실행, 결과는 아래 표. 이 과정에서 발견한 버그 2건도 같이 수정:
  - **버그①**: `filterByRadius()`가 어디서도 호출되지 않아 `transport`가 실제로는 무효과였음(특히 `days=1`이면 완전 무시). `assembleCourse()`에서 앵커 기준 `pool` 필터링으로 연결.
  - **버그②**: `splitIntoDays()`가 거리예산 초과로만 컷을 결정해서, 컷 횟수가 `days-1`로 고정된 상태로 경로 앞쪽에 먼 지점이 몰리면 마지막 날이 나머지를 전부 떠안는 불균형 발생(`area=35,days=3` 실측: 2/2/11). 목표 개수(남은 후보/남은 일수, 매 컷 재계산)를 병행하고 거리컷은 그 날이 목표치 60% 이상 찼을 때만 허용하도록 수정 → 같은 시나리오 3/4/8로 개선.

  | # | 케이스 | 조건 | 결과 |
  | --- | --- | --- | --- |
  | ① | 이동수단 반경 차이 | area=35, start=포항(→감포항 매칭), rows=15, days=1 | car(25km): 감포항+3곳(총 4곳) vs transit(5km): 감포항만(총 1곳) — 버그① 수정 후 실측 차이 확인 |
  | ② | must-include 앵커 | area=1, theme=액티비티, category=액티비티, mood=핫플, mustInclude=국립중앙박물관(의도적 취향 불일치) | 이유 문구에 취향/무드/계절 매칭 근거 없이 "꼭 가고 싶다고 하신 곳이에요"만 붙은 채로 1번 자리에 포함 — 점수 무관 앵커 배치 확인 |
  | ③ | 다일차 분할 | area=35, theme=자연,역사, days=3, rows=20, transport=car | 버그② 수정 전 2/2/11 → 수정 후 3/4/8로 개선(완전 균등은 아니나 지리적 밀집도 반영이라 합리적 범위로 판단) |
  | ④ | 콜드스타트 | area=6(부산), theme=자연,액티비티 | tripCount=0·courseCount=0 → 콜드스타트 판정, "성격이 비슷한 지역(areaCode=39 제주, 유사도 0.93) 참고" 안내문구 노출. 코스 아이템 5곳 전부 부산 실제 장소 — **목표 지역 대체 없음** 확인 |
  | ⑤ | blank vs 온보딩 1개 | `GET /recommend`(B8) — blank 유저 vs `styles=역사` | blank: `blankFallback:true`, 이유는 계절/대표성 기반("여름에 가기 좋아요"/"이 지역 인기 장소예요")만. `styles=역사`: `blankFallback:false`, 매칭 후보만 "취향(자연·역사)과 잘 맞아요" — 랭킹·이유 모두 갈림 확인 |

- **API 노출(2026-07-28)**: `modules/courses`(`CoursesController`/`CoursesService`) — `POST /courses`(생성+저장)·`GET /courses/mine`·`GET /courses/:id`·`POST /courses/:id/events`. `PlacesService`(캐시·쿼터가드)와 앱의 `PrismaService`를 그대로 재사용(스크립트처럼 raw fetch·별도 PrismaClient 안 씀). 기존 B2 `GET /courses`(TourAPI 여행코스 프록시)와 경로는 같지만 메서드(POST)가 달라 충돌 없음. e2e로 생성→목록→상세→이벤트 전부 200, 검증 오류 400, 남의 코스 404 확인.
- **알게 된 한계(2026-07-28 발견, 카카오 연동 세션에서 해결됨)**: mustInclude/start 앵커를 줬을 때 province 단위로 얕게(유형당 12곳) 수집한 후보 중 앵커 반경 안에 드는 게 극소수~0인 문제 — 카카오 카페·맛집 후보를 앵커 좌표 기준으로 수집하면서 자연히 함께 완화됨(§ 카카오 연동 구현 노트). `pop`(가중치 .12) 축만 SavedPlace 데이터 축적 전이라 의도적 보류 유지.
- 지킬 제약(설계 유지): 후보는 TourAPI+카카오뿐(LLM이 장소 생성 안 함), 추천 이유는 매칭 축에서 규칙 조립(LLM 미사용), 가중치·반경은 `course.config.ts` 상수로 분리, 분류 함수는 순수함수 유지. 범위 밖: 협업 필터링·학습형 가중치 자동 최적화·카카오 실이동시간 라우팅·LLM 코스 요약.

### 카카오 연동 구현 노트 (2026-07-29)
결정 S(숙소 영구 제외/카페·맛집 카카오 소스로 부활/source-aware 배제) 이행 — [planning/00_OVERVIEW.md §8](./planning/00_OVERVIEW.md) 참고.

- **0단계 키 검증**: `KAKAO_REST_KEY` 실호출로 카테고리 검색 확인 — 최초 시도 시 `NotAuthorizedError: App(담길) disabled OPEN_MAP_AND_LOCAL service` 발생(REST 키는 유효했으나 카카오 콘솔에서 카카오맵/로컬 제품 미활성화). 사용자가 콘솔에서 OPEN_MAP_AND_LOCAL·카카오 로그인 두 제품을 활성화한 뒤 재시도해 정상 응답(경주 첨성대 인근 카페 5건) 확인. 카카오 로그인 제품도 `kauth.kakao.com/oauth/authorize` 리다이렉트가 에러 페이지 대신 `accounts.kakao.com/login`으로 정상 넘어가는 것으로 활성화 확인(실토큰 없이 검증 가능한 선까지).
- **`POST /auth/kakao`** (`modules/auth`): Passport 의존성이 없는 이 프로젝트 관례대로 `TourApiService`와 동일하게 순수 `fetch`로 `kapi.kakao.com/v2/user/me` 직접 호출. `User.provider`+`providerId`(신규 컬럼, `@@unique([provider, providerId])`) 로 find-or-create. 카카오 계정 이메일에 의존하지 않고 합성 이메일(`kakao_{id}@kakao.triplog.local`)을 써서, 우연히 같은 이메일의 기존 로컬 계정에 자동 연동(계정 탈취 리스크)되는 걸 원천 차단. 최초 가입 시 `signup()`과 동일하게 필수 약관 동의(`agreements`) 요구. **검증은 에러 경로까지만**(`accessToken` 무효 시 401 `KAKAO_TOKEN_INVALID` 확인) — 실토큰 e2e는 Redirect URI 등록 + 실계정 로그인 동의가 필요해 [07_NEXT_STEPS.md](./07_NEXT_STEPS.md) A-3의 "출시 전 필수 검증" 게이트로 이관(프론트 카카오 로그인 연동 시점에 실행).
- **카카오 Local 클라이언트** (`integrations/kakao-local/kakao-local.service.ts`): `TourApiService`와 동일한 모양(순수 fetch, 8초 타임아웃, 내부 에러 타입). 카테고리 검색(`/v2/local/search/category.json`, 카페=CE7/음식점=FD6, x/y+radius, 최대 20km/사이즈 15). `PlacesService.kakaoNearby()`로 캐시(`CacheService.wrap`, TTL 24h — TourAPI list(5분)보다 길게, 상호 존재는 자주 안 바뀜) + 쿼터(`consumeQuota()`에 `prefix` 파라미터 추가해 `kakao:quota:*` 별도 카운터, 일 90,000 — 카카오 무료 티어(10만/일)가 TourAPI(1,000/일)보다 훨씬 넉넉해서 분리).
- **`isExcludedCandidate` source-aware 리팩터** (`tag-rules.ts`, 결정 S-5): 두 번째 인자 `source: 'tour'|'kakao' = 'tour'`(디폴트라 기존 3개 호출부 무변경) 추가. 숙소(32)는 소스 불문 영구 제외(결정 S-1)를 먼저 체크하고, `source==='kakao'`면 그 다음부터 통과, TourAPI(디폴트)는 기존 39/32 제외 그대로.
- **카페·맛집 후보 수집** (`modules/courses/courses.service.ts`): TourAPI 는 areaCode(지역) 단위 수집이지만 카카오 카테고리 검색은 좌표+반경(최대 20km) 기반이라 별도 경로로 분리.
  - **앵커 좌표 우선순위**: `start` > 첫 `mustInclude` > (둘 다 없으면) 이미 모은 TourAPI 후보들의 좌표 중심점(centroid). 이 설계가 **B9 잔여였던 "앵커 주변 후보 밀도 보강" 문제를 그대로 해결**함 — 같은 좌표 기준 수집 로직이라 별도 작업 불필요.
  - 카페(CE7)/음식점(FD6) 각각 검색 후 `contentid`를 `kakao_{id}`로 합성(TourAPI 숫자 id와 네임스페이스 충돌 없음), `contenttypeid/cat2/cat3`에 TourAPI 규칙표를 재사용할 수 있는 코드(`39`/`A0502`/카페는 `A05020900`·음식점은 `A05020100`)를 부여 — 새 태깅 규칙표를 만들지 않고 기존 `deriveAxesFromCategory`/`classifyPlace`를 그대로 통과시키기 위함. `overview` 자리엔 카카오의 `category_name`을 넘겨 기존 무드 키워드 정규식(핫플/인스타감성/로컬)이 그대로 작동하게 함.
  - `isExcludedCandidate(item, 'kakao')` 방어 체크 포함(CE7/FD6만 수집하므로 실제로 걸리는 일은 없음, 숙소 소스 확장 시를 대비한 방어 코드).
  - **콜드스타트 프로필(Stage0)에는 포함 안 함** — `computeCategoryDist`는 TourAPI 4유형 분포로 설계된 비교라 카카오 카페·맛집을 섞으면 왜곡됨.
- **cafe/food 레인 부활** (결정 S-2): `laneOf(axes)`(순수함수, TourAPI 전용 유지)는 건드리지 않고 `courses.service.ts`에서 카카오 후보에만 lane 을 직접 지정(`toCourseCandidate`에 `laneOverride` 파라미터 추가) — TourAPI/카카오 후보 둘 다 `contenttypeid='39'`로 겹쳐 들어와 `laneOf`만으론 구분 불가능해서 내린 선택. `course-score.ts`의 `ATTRACTION_LANES`(무드 유사도 적용 대상)에 `cafe`/`food` 추가 — 이게 없으면 카카오 후보가 항상 중립 0.5 무드 점수로 고정돼 "개인편차 큰 영역일수록 개인화 가치가 크다"는 결정 S 의 핵심을 못 살림. `course-assembly.ts`의 인터리브 순서를 `['sight','culture','festival']` → `['sight','cafe','food','culture','festival']`로 변경(요청 예시 "볼거리→카페→식사→문화" 순서 그대로). 범위 밖으로 뺀 것: `ATTRACTION_LANES`에 있던 기존에 죽어있던 `activity` 레인(어차피 `laneOf`가 절대 만들지 않는 값, 이번 작업과 무관)과 `place_cache` 미러 적재는 손대지 않음.
- **실측 검증(로컬 e2e, area=35, mustInclude=첨성대)**: 카페 2곳(제이커피 경주첨성대점·마리오델모나코, lane=cafe)·음식점 2곳(첨성당·불국빵 첨성대점, lane=food) 실데이터로 코스에 포함 확인. `mood=조용한` 추가 시 카페 2곳만 `parts.mood=1`(음식점은 카카오가 무드 신호가 될 텍스트를 안 줘서 moods=[] → 중립 0.5 유지)로 갈리고 이유 문구에 "선호 분위기(조용한)와 비슷해요"가 붙는 것 확인 — 무드 기반 개인화가 실제로 작동.
- **회귀**: `npm run course:scenarios`(TourAPI 전용 4케이스, DB 미사용) 결과가 변경 전후 **완전히 동일**(`git stash`로 변경분 제거 후 재실행해 diff 확인). 기존 5케이스(`course:full` ①~④ + `GET /recommend` ⑤)도 전부 원래 문서화된 결과와 동일하게 재현(반경 차이 4곳/1곳, must-include 앵커 배치, 3일 분할 3/4/8, 콜드스타트 유사지역 areaCode=39·유사도 0.93, blank/styles 랭킹 갈림) — 카카오 연동이 기존 TourAPI 전용 경로에 부작용을 남기지 않았음을 확인.

### B6 구현 노트 (2026-07-16)
- **모듈:** `modules/feed`(개인/공개 피드), `modules/social`(좋아요·댓글·찜), `common/moderation/BlockFilterService`(@Global, 양방향 차단 제외 — B7가 재사용).
- **공개 전환:** `Trip.publishedAt` 은 여행이 `public` 으로 바뀔 때 세팅, `private` 복귀 시 null → 공개 피드 정렬/노출 기준. (`trips.service` create/update).
- **강제 규칙:** 남의 여행 상호작용/조회는 `visibility='public'` + 상호 차단 없음일 때만 허용, 아니면 404(존재 노출 방지).
- **카운트:** 좋아요/댓글은 `$transaction` 으로 `likeCount`/`commentCount` 원자 갱신.
- **B7 게이트:** 차단 필터 코드는 이미 살아있고 `Block` 테이블만 채우면 즉시 작동 — B7은 `/blocks·/reports·/inquiries` 쓰기 API + 계정삭제 배치만 남음.

### B7 구현 노트 (2026-07-16)
- **모듈:** `modules/moderation` — `ModerationService`(차단·신고·문의), `AccountService`(계정·데이터 하드삭제), `moderation.controller`+`account.controller`.
- **차단:** 자기차단 400·대상존재 확인·멱등. 조회 제외는 B6 `BlockFilterService` 가 이미 담당.
- **신고:** 대상 존재 확인(허수 404)·같은 대상 미처리(open/reviewing) 중복 방지·상태머신 `open→reviewing→resolved|rejected`(역전이 409). 상태변경은 `AdminGuard`(`.env ADMIN_USER_IDS`) 게이트.
- **계정삭제(`DELETE /account`, `DELETE /users/me` 공통):** 여행/아이템·미디어(S3 prefix `media/{userId}/`)·좋아요·댓글·찜·프로필·약관·차단 purge. **남의 여행에 남긴 좋아요/댓글은 해당 `likeCount/commentCount` 보정 후 삭제.** 신고는 `reporterId` **분리보관**(부정이용 방지), 문의는 `userId` de-link. 회원정보는 tombstone 비식별화(재로그인 차단·이메일 재사용 가능).
- **주의:** 미디어 S3 삭제는 트랜잭션 밖(외부 I/O) — 실패해도 DB purge 는 진행(로그만). `Media` 는 스칼라 FK라 DB cascade 없음 → 명시적 deleteMany.

---

## 3. 내부 API 엔드포인트 (구현됨)

Base `/api/v1` · 인증 필요 시 `Authorization: Bearer <access>` · 표준 에러 `{ "error": { "code", "message", "detail" } }`

```
# 헬스 (프리픽스 제외)
GET    /health                     db/redis/키 상태

# 장소 (B2 · 공개)
GET    /places/nearby?lat&lng&radius&type
GET    /places/search?q&type
GET    /places/:contentId?contentTypeId    # 개요+운영정보+이미지+연관+코스 병합
GET    /festivals?date&areaCode
GET    /courses?areaCode
GET    /meta/areas · /meta/categories

# 인증/계정 (B3)
POST   /auth/signup · /auth/login · /auth/refresh
GET    /users/me · PUT /users/me/profile · DELETE /users/me

# 여행 (B4 · 인증)
POST   /trips · GET /trips · GET /trips/:id
PATCH  /trips/:id/end · PUT /trips/:id · DELETE /trips/:id
POST   /trips/:id/items · DELETE /trips/:id/items/:itemId

# 미디어 (B5 · 인증)
POST   /media/upload-url · POST /media/:id/complete · GET /media/:id

# 피드·소셜 (B6 · 인증)
GET    /feed/me                            개인 피드(내 여행, 최근순)
GET    /feed/public?area&sort=recent&page&limit   공개 피드(차단 제외, 공개순)
POST   /trips/:id/likes                    좋아요 토글 → {liked, likeCount}
POST   /trips/:id/comments · GET /trips/:id/comments · DELETE /comments/:id
POST   /saves · GET /saves · DELETE /saves/:contentId    장소 찜(멱등)

# 모더레이션 (B7 · 인증 · 앱스토어 게이트)
POST   /blocks · DELETE /blocks/:userId · GET /blocks       사용자 차단
POST   /reports · GET /reports/me                          신고 접수·내 신고내역
PATCH  /reports/:id/status                                 운영자 상태변경(ADMIN_USER_IDS 게이트)
POST   /inquiries · GET /inquiries/me                      1:1 문의
DELETE /account                                            계정+데이터 삭제(= DELETE /users/me)

# 추천 (B8 · 인증)
GET    /recommend?area&limit&styles                        프로필+지역 기반 다축 코스(이유 포함, styles=소프트 온보딩)
GET    /recommend/now?lat&lng&radius&limit                 "지금 갈 만한 곳"(근접+시간·계절+근처축제)
POST   /behaviors                                          행동로그 적재(view/save/like/watch/visit) — 수집만

# 코스 (B9 · 인증)
POST   /courses                                             다일차 코스 생성(area 필수·theme/mood/category/liked/
                                                             mustInclude/start/transport/days 선택) → 저장+반환
GET    /courses/mine                                        내가 생성한 코스 목록(경량)
GET    /courses/:id                                         내 코스 상세(본인만, 404로 존재 비노출)
POST   /courses/:id/events                                  코스 이벤트 로깅(shown/saved/edited/place_removed)
```
> `GET /courses`(쿼리 `areaCode`)는 B2의 TourAPI 여행코스 프록시(비인증, `places.controller`)로 별개 — 메서드(GET vs POST)가 달라 경로 충돌 없음.

---

## 4. 로컬 실행 방법

> 이 환경엔 docker/postgres/redis/S3 가 없어 **설치 0 대체 인프라**로 돌린다(운영은 실 PostgreSQL/Redis/S3).

```bash
cd triplog/backend
npm install

# 인프라 (각각 별도 터미널, Ctrl+C 종료)
node scripts/dev-db.mjs        # :5432  PGlite (WASM Postgres)
node scripts/dev-s3.mjs        # :9000  s3rver (S3 목, 자격증명 S3RVER/S3RVER)

npm run db:push               # 스키마 반영 (최초 1회)
npm run start:dev             # :3100  API 서버
```

- 앱 포트 **3100** (3000은 로컬 타앱 점유)
- Redis 는 선택 — 없으면 캐시/쿼터 graceful 비활성
- 데이터 영속: `.pglite/`, `.s3/` (gitignore)

### 대체 인프라 매핑 (로컬 → 운영)
| 로컬(설치 0) | 운영 |
| --- | --- |
| PGlite (`dev-db.mjs`) | PostgreSQL + PostGIS |
| s3rver (`dev-s3.mjs`) | AWS S3 + CloudFront |
| ffmpeg-static (번들) | ffmpeg 워커 → AWS MediaConvert |
| 인라인 인코딩 | BullMQ + Redis |
| (없음) | Redis (캐시·큐·쿼터) |

---

## 5. 기술 스택 (확정)

NestJS 11 · Prisma 6 · PostgreSQL(PostGIS) · Redis(캐시/큐) · BullMQ+ffmpeg(미디어) · S3/CloudFront · JWT+bcryptjs.
Node 24 내장 `fetch` 사용(외부 HTTP 의존성 0). 결정 근거는 [planning/00_OVERVIEW §8](./planning/00_OVERVIEW.md).

---

## 6. 남은 작업

| 단계 | 내용 | 비고 |
| --- | --- | --- |
| B9 잔여 (의도적 보류) | `pop`(인기) 축 SavedPlace 연동(찜 데이터 쌓이기 전엔 효과 0) · `region_profiles` 사전계산 적재(현재 즉석 계산, 급하지 않음). 앵커 주변 후보 밀도 보강은 카카오 연동(2026-07-29)으로 **해결됨** | 데이터 축적 후 |
| B8 잔여 | 온보딩 UI(프론트)의 travelStyles 옵션 목록에서 맛집/카페 항목 제거(백엔드는 이미 미매칭 처리 — 카카오 카페·맛집도 무드 유사도로만 개인화하고 travelStyles 매칭 대상은 아님) | 프론트 담당 |
| B10~ | 친구공개·실시간 공동편집·혼잡도/날씨·LLM(추천이유/코스요약, 후보는 API·설명만) | 후순위 |
| 잔여 | 카카오 로그인 실토큰 e2e(Redirect URI 등록 필요, 07_NEXT_STEPS A-3 게이트) · B5 BullMQ · 미디어↔기록 연결 · `place_cache` 미러(추천 축 영속화) | 외부 설정/Redis |

---

## 7. 환경 특이사항 / 주의

- **docker·brew·postgres·redis 전무** → PGlite/s3rver/ffmpeg-static 로 로컬 검증. 운영 배포 시 실 인프라로 교체.
- 미디어 인코딩은 현재 **인라인**(Redis 없음). 운영 전 **BullMQ 큐잉**으로 교체 필요(durability).
- 공개범위는 **2단계(private/public)** enum — 친구공개는 후순위 무손실 확장 (결정 D).
- 좌표는 Float lat/lng. **PostGIS geography 전환은 후속**(반경쿼리 성능 시).
