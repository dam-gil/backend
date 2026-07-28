# Triplog — 실행 투두 (순서대로 해결용)

> 위에서 아래로 진행. 각 항목은 **완료 조건**을 만족하면 `[x]` 체크.
> 근거: 제품 기획([planning/](./planning/)) · 결정 로그([planning/00_OVERVIEW §8](./planning/00_OVERVIEW.md)) · 백엔드 설계([04_BACKEND_DESIGN](./04_BACKEND_DESIGN.md)) · API 현황([01_API_STATUS](./01_API_STATUS.md))
> 표기: 🟢쉬움 🟡보통 🟠외부신청대기 🔴난이도높음 · ⏱예상
> 스택 확정: **NestJS + Prisma + PostgreSQL/PostGIS + Redis/BullMQ + S3/CloudFront** (결정 A)

---

## ✅ Phase 0 — 검증 (완료)
- [x] TourAPI 인증키 유효성 확인 (`.env` 키 검증됨)
- [x] 핵심 6+3 엔드포인트 실호출 검증 (`01_API_STATUS.md`)
- [x] 실현성 분석 (`02_FEASIBILITY.md`)
- [x] 동작 프로토타입 (검색→상세→축제/코스, `prototype/`)

## ✅ Phase 0.5 — 기획·설계 확정 (완료 2026-07-11)
- [x] 기획안 4종 문서화 (`planning/00~04`)
- [x] 핵심 결정 확정 — 스택·공개범위 2단계·친구 후순위·TourAPI 우선 (`00_OVERVIEW §8`)
- [x] 백엔드 설계 NestJS 확정본 (`04_BACKEND_DESIGN`)

---

## 🗄️ Phase 1 — 착수 전 준비 (외부 신청 + 환경) 🟠🟢
> 승인 대기가 있는 외부 신청은 **오늘 눌러두고**, 그 사이 환경을 세팅한다.

### 1-1. 인증키·계정 정리 🟢 ⏱0.5h
- [ ] `.env` 키(`ba9e82a…`)로 통일, 옛 키(`e375d70…`) 폐기
- [ ] data.go.kr **운영계정 전환 신청** (일 1,000건 → 상향) — 완료: 마이페이지 한도 상향 확인
- [ ] 키를 코드/문서/깃에 하드코딩 금지 (`.env`만, `.gitignore` 확인)

### 1-2. 카카오 키 발급 🟢 ⏱0.5h — ✅ 완료 (2026-07-29)
- [x] Kakao Developers 앱 생성 → **JavaScript 키**(지도) + **REST 키**(Local API·소셜 로그인) 발급 — 사용자 보유
- [x] **`backend/.env` 의 `KAKAO_REST_KEY=` 에 REST 키 입력**
- [x] REST 키로 Kakao Local 검색 1건 성공 확인(콘솔에서 OPEN_MAP_AND_LOCAL 활성화 필요했음) → 카페·맛집 후보 수집·카카오 로그인 구현 완료(05_BUILD_PROGRESS §2 카카오 연동 구현 노트)
- [ ] (프론트) 플랫폼 등록 + 빈 지도 1개 렌더링

### 1-3. AWS 미디어 인프라 🟡 ⏱1h → ⚠️ B5 전제
- [ ] S3 버킷 생성 + presigned 정책, (선택) CloudFront 배포
- [ ] 로컬은 **minio**로 대체(운영 동형) — `docker-compose`에 포함
  - **완료:** presigned PUT으로 파일 1개 업로드→URL 재생 확인

### 1-4. (외부신청) 상황·추천용 데이터 🟠 ⏱신청 0.5h/승인 대기
- [ ] 혼잡 위젯 **15128555** · 지역별 방문자수 **15101972** · 연관 관광지 **15128560** 신청
- [ ] (선택) 지역별 관광수요 강도 **15151868**
  - **완료:** 승인 후 매뉴얼에서 엔드포인트 확보 → `test_apis.sh`에 실호출 1건씩 추가 resultCode=0000
  - ※ 미승인 시 관련 기능(혼잡도 등)은 UI 숨김. B8~ 후순위라 착수를 막지 않음.

---

## 🔧 Phase 2 — 백엔드 빌드 (B1~B9)
> 순서·산출물은 [04_BACKEND_DESIGN §11](./04_BACKEND_DESIGN.md) 기준. **B5 미디어는 최우선 리스크라 B2와 병행 착수.**

### B1. 스캐폴딩 🟢 ⏱0.5d — ✅ 대부분 완료 (2026-07-12)
- [x] NestJS + Prisma + `docker-compose`(postgres/PostGIS·redis·minio) 세팅 (`backend/`)
- [x] `prisma/schema.prisma`에 §3 전 모델 이식 → `prisma validate` 통과, 클라이언트 생성
- [x] `GET /health`(DB/Redis/TourAPI 키 상태 리포트) — 빌드·부팅·200 확인 (**포트 3100**, 3000은 로컬 타앱 점유)
- [x] **로컬 DB 확보**: docker/brew 없어 **PGlite 임베디드 Postgres**(`npm run db:dev` → 5432) 사용, `db push`로 스키마 반영, health `db=up` 확인
  - **완료 조건:** 실행되는 빈 서버 + `/health` 200 ✅ + DB 연결 ✅ (Redis 는 선택 — graceful)

> **로컬 DB 안내:** 이 환경엔 docker/postgres 가 없어 **PGlite**(WASM Postgres, 설치 0)로 대체.
> `npm run db:dev`(포트 5432 리슨) → `npm run db:push`(스키마 반영). 진짜 postgres 쓸 수 있으면 `docker compose up -d` 우선.

### B2. 외부 API 연동 레이어 🟢 ⏱2~3d — ✅ 완료 (2026-07-12)
- [x] `prototype/server.js`의 nearby/search/detail/festival/course/related 로직을 `integrations/tour-api`로 이식 (Node 내장 fetch)
- [x] Redis 캐시(상세 7일 / 목록 5분 / 축제 6h / 코스·메타 7~30일) + 일일 쿼터 가드 — **Redis 없으면 graceful 폴백**
- [x] `/places/*` `/festivals` `/courses` `/meta/*` + 표준 에러 필터(`{error:{code,message,detail}}`)
  - **완료:** 라이브 검증 — nearby 116·search(경복궁) 12·festival 493·course·meta·상세 병합(img7/related4) 통과 ✅
  - [ ] (Redis 기동 후) 같은 요청 반복 시 API 미호출 로그 확인 · (선택) 상세 DB `place_cache` 미러

### B3. 인증·프로필·약관동의 🟡 ⏱3~4d — ✅ 완료 (2026-07-12, DB 검증 포함)
- [x] 회원가입(이메일)+JWT(access/refresh) + `JwtAuthGuard`/`@CurrentUser` — bcryptjs 해시
- [x] 온보딩 프로필 `GET/PUT /users/me/profile`, 계정삭제 `DELETE /users/me`(soft delete)
- [x] **약관동의 이력 기록**(`UserAgreement`, 필수 미동의 시 400 차단), 만14세 확인
- [x] 표준 필터에 Prisma 에러 매핑(503 DB_UNAVAILABLE / 409 / 404, 내부정보 미노출)
- [x] **DB end-to-end 검증** (PGlite dev-db): 가입→로그인→me→프로필→삭제→삭제후차단 + 동의 이력 저장 ✅
- [x] **카카오 소셜 로그인**(`POST /auth/kakao`) — 구현 완료(2026-07-29, 결정 E). 에러 경로(무효 토큰→401)까지 검증. 실토큰 e2e는 Redirect URI 등록 필요해 [07_NEXT_STEPS.md](./07_NEXT_STEPS.md) A-3 "출시 전 필수 검증" 게이트로 이관

### B4. 여행 세션·기록 🟡 ⏱3~4d — ✅ 완료 (2026-07-12, DB 검증 포함)
- [x] `/trips` Start/END, 타임라인(items 촬영시각순), 제목·공개범위(2단계) 수정, 삭제(기록 cascade)
- [x] 기록 추가 + 위치 → `locationBasedList2`(B2) **자동 장소 매칭**(반경 500m 최근접), 개별 기록/위치 삭제
- [x] 소유권 강제(남의 여행 404), 인증 가드 적용
  - **완료:** 여행이 타임라인으로 자동 정리 + 장소 태깅 — 경포대 좌표→"초당두부"(73.9m) 매칭 검증 ✅
  - [ ] (선택) 타임라인 응답에 매칭 장소 상세 조인(place_cache), 미디어 참조 연결은 B5

### B5. 미디어 파이프라인 🔴 ⏱1~1.5주 — ✅ 핵심 완료 (2026-07-12, 실영상 검증)
- [x] `/media/upload-url`(presigned PUT) + `/media/:id/complete` + `GET /media/:id`(상태·재생URL)
- [x] **ffmpeg 트랜스코딩**(h264 mp4 +faststart) + 썸네일 추출 (ffmpeg-static/ffprobe-static)
- [x] 영상 **3~5초 길이 검증**(1~8s), 완료 시 `ready`(재생URL+썸네일) / 초과 시 `failed`
- [x] 로컬 검증: s3rver(S3 목) + PGlite — 4초→ready·10초→failed·S3에 original/play/thumb 저장 ✅
- [ ] **BullMQ 큐잉**(Redis 필요) — 현재 인라인 처리, 운영 전 durable 큐로 교체
- [ ] 미디어 ↔ `trip_item` 연결(기록에 mediaId), 스마트 인포 뷰어(영상 응답에 place 조인) · CloudFront

> **로컬 S3:** `npm run db:dev`(5432) + **`node scripts/dev-s3.mjs`(9000, s3rver)** 병행. 자격증명 `S3RVER/S3RVER`.

### B6. 피드·소셜 🟡 ⏱1주 — ✅ 완료 (2026-07-16, DB e2e 검증)
- [x] 개인 피드(`/feed/me`) + 공개 숏폼(`/feed/public`, 최신 공개순 + `area` 필터, page/limit)
- [x] 좋아요 토글(`/trips/:id/likes`)·댓글(`/trips/:id/comments`, `DELETE /comments/:id` 본인만)·장소 찜(`/saves` 멱등)
- [x] **공개범위 강제 필터**(`visibility='public'`만 노출) + **양방향 차단 제외**(`BlockFilterService`, @Global — B7 재사용)
- [x] `Trip.publishedAt` 공개 전환 세팅/비공개 복귀 시 null, 좋아요/댓글 카운트 `$transaction` 원자 갱신
  - **완료:** 2계정 e2e — 공개피드 노출·닉네임 조인·liked 플래그·카운트·본인만 삭제(403)·차단 시 404+피드 제외 ✅

### B7. 모더레이션 (앱스토어 게이트) 🟡 ⏱4~5d — ✅ 완료 (2026-07-16, DB e2e 검증)
- [x] 신고 `/reports`(대상존재 확인·중복 open 방지) + `GET /reports/me` + 운영자 상태머신 `PATCH /reports/:id/status`(open→reviewing→resolved|rejected, `AdminGuard`=`ADMIN_USER_IDS`)
- [x] 차단 `/blocks`·`DELETE /blocks/:userId`·`GET /blocks`(자기차단 400·멱등) + **전 조회 필터는 B6 `BlockFilterService` 로 이미 강제**
- [x] 문의 `/inquiries`+`GET /inquiries/me`, 본인 콘텐츠 삭제(기존 trips/comments delete), **계정+데이터 삭제**(`DELETE /account`=`/users/me`, S3 prefix 하드삭제, 카운트 보정, 신고 분리보관, 회원정보 비식별화)
  - **완료:** 3계정 e2e — 차단 피드제외·신고 상태머신/게이트403/역전이409·계정삭제 시 콘텐츠 purge+남의여행 좋아요 1→0 보정+신고 분리보관 확인 ✅ (03_PRIVACY_SECURITY §11 체크리스트 5~10 충족)

### B8. 규칙기반 추천 🟡 ⏱1주 — ✅ 완료 (2026-07-16, 실 TourAPI 검증)
> **다축 태깅 설계 완료** ([06_TAGGING_SCHEME](./06_TAGGING_SCHEME.md)) — 점수는 06 §5 다축 모델.
- [x] (설계) 온보딩 태그 ↔ 카테고리 다축 매핑 + cat3→축 파생 매트릭스 + 점수식
- [x] `deriveAxesFromCategory`(Group A 목록) / `deriveAxesFromIntro`(Group B 상세) — **후보에서 실시간 파생**(place_cache 미적재라 축 컬럼은 미러 적재 시로 연기; 순수함수라 drop-in)
- [x] `tag-rules.ts` 상수 + 규칙 점수기(테마·지역·동행·계절·시간·접근·비용·인기, 합 1.0) + 레인 인터리브 다양성
- [x] `/recommend`(선호지역+area override), `/recommend/now`(근접+시간·계절+근처축제), 행동로그 `/behaviors` **수집만**
  - **완료:** 프로필(선호지역/스타일) 입력 시 이유 포함 추천 카드 N개 — 경북→팔공산·낙동강 코스, 경주 좌표→근접순+야간매칭+교촌버스킹 축제 ✅
  - **2026-07-21 결정:** 음식점·카페(contentTypeId 39)는 AI 추천 범위에서 제외(품질·개인화 신뢰도 문제) — B8·B9(코스 생성) 모두 적용
  - **2026-07-22 결정:** 숙박(contentTypeId 32)도 동일 적용 — 개인편차가 크고 유저가 별도로 정하는 영역이라 판단. 단 B9 다일차 코스(`days>1`)에서 "숙박 정보 부재"가 실사용에 문제 될 수 있어 Stage 4/5 구현 시 재검토 필요
  - **2026-07-28 재검토(결정 S):** 위 07-21 결정의 "개인편차·개인화 신뢰도 문제"라는 근거를 재확인한 결과, **개인편차가 크다는 건 오히려 개인화 가치가 크다는 뜻**으로 결론 — 카페·맛집은 폐기가 아니라 카카오 Local로 소스 교체 후 존치. 숙박은 별개 사유(예약 결정 영역)로 영구 제외 유지. 이 시점엔 카카오 전이라 동작 변경 없이 결정만 기록. **2026-07-29 구현 완료** — `isExcludedCandidate` source-aware 리팩터 + 카카오 카페·맛집 개인화 레인. 상세: [planning/00_OVERVIEW.md §8 결정 S](./planning/00_OVERVIEW.md), [05_BUILD_PROGRESS.md §2 카카오 연동 구현 노트](./05_BUILD_PROGRESS.md)
  - **잔여(후속):** `place_cache` 축 컬럼 영속화(쿼터 절감)·시간대 파서 견고화·태깅 육안검수(06 §7)

---

## ⏭ Phase 3 — 후순위 / 확장 (B9~)
- [ ] 친구공개(`visibility`에 `friends` 추가 + `Friendship`) — 결정 C
- [ ] 그룹 여행 **실시간 공동편집**(Socket.io + Redis Pub/Sub) 🔴
- [ ] `/feed/live` 날씨·혼잡도(외부 데이터 승인 후) 🟠
- [ ] LLM 추천이유/코스요약/Q&A (RAG) — 후보는 **반드시 API에서**, LLM은 설명만
- [ ] 얼굴/번호판 AI 블러, 영상 자막·필터·음악
- [ ] 좌표 분리 암호화(`record_geo`)·행동로그 가명화 (프라이버시 강화)

---

### 다음 한 걸음 (오늘 바로)
1. `1-1` 운영계정 전환 + `1-4` 데이터 3종 신청 (승인 대기 흡수)
2. `1-2` 카카오 JS/REST 키, `1-3` S3(또는 minio) 세팅
3. **`B1` 스캐폴딩** 착수 → 이어서 `B2`(프로토타입 이식)로 통합 데모, `B5`(미디어) 병행 리스크 검증
