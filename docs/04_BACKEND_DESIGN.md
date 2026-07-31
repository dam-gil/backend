# Triplog — 백엔드 설계 문서 (NestJS)

> 대상: 서버/백엔드 담당 · 스택: **Node.js + NestJS + Prisma + PostgreSQL/PostGIS**
> 근거: 제품 기획([planning/](./planning/)) · 데이터 검증([01_API_STATUS](./01_API_STATUS.md)) · 실현성([02_FEASIBILITY](./02_FEASIBILITY.md)) · 결정 로그([planning/00_OVERVIEW §8](./planning/00_OVERVIEW.md))
> 개정: 2026-07-11 — FastAPI 전제에서 **NestJS 결정본**으로 전면 개정. 이 문서가 백엔드 설계 단일 소스.

> **확정된 결정(00_OVERVIEW §8) 반영:**
> A) 스택=NestJS · B) 장소 후보=TourAPI 우선+`place.source` · C) 친구=후순위 · D) 공개범위=2단계 enum · E) 소셜=카카오 우선 · F) 지원금=후순위

---

## 1. 아키텍처 개요

```
[모바일/웹 클라이언트]
        │ HTTPS (JWT)
        ▼
┌──────────────────────── NestJS 앱 ────────────────────────┐
│  modules/  auth · users · trips · media · places · feed ·  │
│            recommend · social · moderation                 │
│  integrations/  tour-api · kakao (캐시+레이트리밋)          │
│  common/  guards · interceptors · filters(에러 표준화)      │
│  prisma/  스키마 + 마이그레이션                             │
└───┬──────────┬───────────┬───────────┬──────────┬──────────┘
    ▼          ▼           ▼           ▼          ▼
PostgreSQL   Redis      S3 +        BullMQ      외부 API
(+PostGIS)  (캐시/큐)  CloudFront  (ffmpeg      TourAPI /
                       (미디어)     인코딩 워커) Kakao
```

- **핵심 원칙:** TourAPI·Kakao 키와 호출은 **서버에만**. 클라이언트는 내부 API만 호출.
- **미디어가 심장:** 숏폼 업로드→인코딩→CDN 파이프라인이 최상위 리스크(§5). 나머지는 정형 CRUD.
- **캐싱 필수:** TourAPI 개발계정 **일 1,000건** → Redis 캐시로 방어(§6).
- 관광지 원본은 `place_cache`로 부분 미러링해 반복 호출 제거.

### 권장 기술 스택
| 레이어 | 선택 | 비고 |
| --- | --- | --- |
| 프레임워크 | **NestJS** (Express/Fastify 어댑터) | 도메인 많음 → 모듈 구조. 프로토타입도 JS |
| DB | **PostgreSQL 15+ (PostGIS)** | 관계형 + 좌표 반경 검색 |
| ORM | **Prisma** | 스키마·마이그레이션 DX |
| 캐시/큐 | **Redis 7 + BullMQ** | TourAPI 캐시 + 인코딩 잡 큐 |
| 미디어 저장/배포 | **AWS S3 + CloudFront** | presigned 업로드 + CDN |
| 영상 인코딩 | **초기: ffmpeg 워커 / 확장: AWS MediaConvert** | MVP 저비용 → 트래픽 시 관리형 |
| 인증 | **JWT(access+refresh) + 카카오 소셜** | 애플 로그인은 iOS 심사 시 추가(결정 E) |
| HTTP 클라이언트 | axios/undici | TourAPI·Kakao 호출 |
| 실시간(후순위) | Socket.io + Redis Pub/Sub | 그룹 공동편집(B9) |
| 배포 | Docker → (MVP) Railway/Render → (확장) AWS ECS | 미디어는 S3 직결 |

---

## 2. 디렉토리 구조 (제안)

```
backend/
├─ src/
│  ├─ main.ts                    # 부트스트랩
│  ├─ app.module.ts
│  ├─ common/                    # guards, interceptors, filters(에러표준화), decorators
│  ├─ config/                    # @nestjs/config (.env)
│  ├─ prisma/                    # PrismaService
│  ├─ modules/
│  │  ├─ auth/                   # 회원가입/로그인/JWT/카카오/약관동의
│  │  ├─ users/                  # 프로필/온보딩/계정삭제
│  │  ├─ trips/                  # 여행 세션·기록·타임라인
│  │  ├─ media/                  # presigned 발급·완료·인코딩 큐잉
│  │  ├─ places/                 # TourAPI/Kakao 프록시(캐시 경유)
│  │  ├─ recommend/              # 규칙 점수 추천
│  │  ├─ feed/                   # 개인/공개 피드
│  │  ├─ social/                 # 좋아요·댓글·찜
│  │  └─ moderation/             # 신고·차단·문의
│  ├─ integrations/  tour-api/  kakao/
│  └─ workers/       media-encode.processor.ts   # BullMQ ffmpeg 워커
├─ prisma/  schema.prisma  migrations/
├─ test/
├─ .env  docker-compose.yml  package.json  tsconfig.json
```

---

## 3. 데이터 모델 (Prisma / PostgreSQL)

> 시간 `timestamptz`, PK `bigint`(또는 cuid). 위치는 PostGIS `geography(Point,4326)` 권장(없으면 `double precision` lat/lng).
> **결정 반영:** `visibility`는 문자열 enum 2단계(D), `place.source`(B), 친구 테이블 없음(C), `user_agreements` 추가.

```prisma
// enum
enum Visibility { private public }          // 결정 D — 후일 friends 추가 시 값만 확장
enum MediaKind  { photo video }
enum MediaStatus { pending encoding ready failed }
enum PlaceSource { tour kakao }             // 결정 B

// 3.1 사용자
model User {
  id            BigInt   @id @default(autoincrement())
  email         String   @unique
  nickname      String
  passwordHash  String?                     // 소셜 로그인 시 null
  provider      String   @default("local")  // local/kakao/apple
  status        String   @default("active")
  createdAt     DateTime @default(now())
  deletedAt     DateTime?                    // 탈퇴 시 파기 스케줄
}

// 3.2 약관 동의 이력 (앱스토어·PIPA — 04_CONSENT_TERMS §15)
model UserAgreement {
  id        BigInt   @id @default(autoincrement())
  userId    BigInt
  docType   String   // terms/privacy/age14/location/marketing/push/taste
  version   String
  agreed    Boolean
  agreedAt  DateTime @default(now())
  @@index([userId, docType])
}

// 3.3 온보딩/취향 (추천 1단계)
model UserProfile {
  userId       BigInt   @id
  travelStyles String[] @default([])   // 힐링/맛집/자연/역사/감성카페
  wishAreas    Int[]    @default([])   // TourAPI areaCode
  companion    String?                 // solo/friend/couple/family
  transport    String?                 // walk/transit/car
  budget       String?
  interests    String[] @default([])
  updatedAt    DateTime @updatedAt
}

// 3.4 여행 세션 (Start/END)
model Trip {
  id          BigInt   @id @default(autoincrement())
  userId      BigInt
  title       String?
  startedAt   DateTime @default(now())
  endedAt     DateTime?                // null=진행중
  visibility  Visibility @default(private)   // 결정 D
  areaCode    Int?                     // 대표 방문 지역(피드 필터)
  coverMediaId BigInt?
  publishedAt DateTime?                // 공개 전환 시각(피드 정렬)
  likeCount   Int @default(0)
  commentCount Int @default(0)
  createdAt   DateTime @default(now())
  @@index([userId, startedAt])
}

// 3.5 기록 아이템 (타임라인 단위)
model TripItem {
  id             BigInt   @id @default(autoincrement())
  tripId         BigInt
  kind           MediaKind
  capturedAt     DateTime                 // 정렬 기준
  lat            Float?
  lng            Float?
  note           String?
  placeContentId String?                  // 매칭 장소(place_cache)
  createdAt      DateTime @default(now())
  @@index([tripId, capturedAt])
}

// 3.6 미디어 (S3 참조)
model Media {
  id          BigInt   @id @default(autoincrement())
  tripItemId  BigInt?
  ownerId     BigInt
  storageKey  String                       // s3 object key
  mime        String?
  thumbKey    String?
  durationSec Int?                          // 영상 3~5초 검증
  bytes       BigInt?
  status      MediaStatus @default(pending)
  createdAt   DateTime @default(now())
}

// 3.7 장소 캐시 (TourAPI/Kakao 부분 미러)
model PlaceCache {
  contentId     String   @id              // TourAPI contentid / kakao place id
  source        PlaceSource @default(tour) // 결정 B
  contentTypeId String?
  title         String?
  addr1         String?
  lat           Float?
  lng           Float?
  cat1 String? cat2 String? cat3 String?
  firstImage    String?
  overview      String?
  intro         Json?                       // usetime/restdate/parking...
  images        Json?                       // [url,...]
  fetchedAt     DateTime @default(now())    // 캐시 신선도
  @@index([contentTypeId, cat2])
}

// 3.8 소셜 — 좋아요/댓글/찜
model Like    { userId BigInt  tripId BigInt  createdAt DateTime @default(now())  @@id([userId, tripId]) }
model Comment {
  id BigInt @id @default(autoincrement())
  tripId BigInt  userId BigInt?  body String
  createdAt DateTime @default(now())  deletedAt DateTime?
  @@index([tripId, createdAt])
}
model SavedPlace { userId BigInt  contentId String  createdAt DateTime @default(now())  @@id([userId, contentId]) }

// 3.9 모더레이션 (앱스토어 필수 — 03_PRIVACY_SECURITY §5·§11)
model Block   { blockerId BigInt  blockedId BigInt  createdAt DateTime @default(now())  @@id([blockerId, blockedId]) }
model Report  {
  id BigInt @id @default(autoincrement())
  reporterId BigInt?  targetType String  targetId BigInt  reason String  detail String?
  status String @default("open")  createdAt DateTime @default(now())
}
model Inquiry { id BigInt @id @default(autoincrement())  userId BigInt?  kind String  body String  status String @default("open")  createdAt DateTime @default(now()) }

// 3.10 행동 로그 (추천 2단계 — 지금은 수집만, 가명화 권장)
model BehaviorLog {
  id BigInt @id @default(autoincrement())
  userId BigInt?  action String   // view/save/like/watch/visit
  contentId String?  weight Float @default(1.0)  createdAt DateTime @default(now())
  @@index([userId, createdAt])
}
```

> **후순위(스키마만 열어둠):** 친구=`Friendship`(결정 C), 그룹 공동편집=`TripMember`, `record_geo`(좌표 분리 암호화)는 프라이버시 강화 시 도입. MVP 미구현.

---

## 4. 인증·계정 (MVP 필수)

- 회원가입(이메일+비번), **카카오 소셜 로그인**, JWT access(단기)+refresh(회전).
- 가입 시 **약관 동의 이력 기록**(`UserAgreement`) — 필수 항목 미동의 시 가입 차단. (04_CONSENT_TERMS §15)
- **만 14세 확인**(현재 자기확인 체크, 인증 방식 TODO).
- **계정+데이터 삭제** `DELETE /account`: 즉시 `deletedAt` 마킹 → 배치로 S3 미디어·개인정보 하드삭제, 분리보관 대상만 예외. (03 §7)

---

## 5. 미디어 파이프라인 (핵심 · 최우선 리스크 검증)

숏폼 서비스의 심장. **서버 부하를 피하려 클라이언트가 S3로 직접 업로드**하고 서버는 발급·상태관리·인코딩만.

```
1. POST /media/upload-url   → 서버가 S3 presigned PUT URL 발급 + Media(pending) 생성
2. 앱이 S3로 직접 업로드
3. POST /media/:id/complete → BullMQ 인코딩 잡 등록 (status=encoding)
4. ffmpeg 워커: mp4/HLS 변환 + 모바일 세로 화질 프로필 + 썸네일(대표 프레임)
5. 완료 → status=ready, thumbKey/durationSec 기록
6. CloudFront로 서빙
```

- **영상 길이 서버 검증:** `kind=video`는 3~5초(여유 `durationSec BETWEEN 1 AND 8`).
- **스마트 인포 뷰어:** 영상 응답에 `place`(tripItem.placeContentId → PlaceCache 조인) 포함 → 프론트가 화면 이탈 없이 상세 렌더.
- (후순위) 얼굴/번호판 AI 블러는 인코딩 파이프라인 훅으로 추가.

> ⚠️ **B5 착수 시 이 파이프라인을 가장 먼저 뚫어라.** "업로드→인코딩→CDN 재생"이 되면 나머지는 정형 CRUD.

---

## 6. 외부 API 연동 레이어 (TourAPI + Kakao)

일 1,000건 방어 + 에러 표준화 + 재사용. **모든 관광 데이터는 이 레이어만 통과.**

### 6.1 캐싱 전략
| 데이터 | 저장소 | TTL/전략 |
| --- | --- | --- |
| 상세(common/intro/image) | `PlaceCache`(DB)+Redis | 7~30일, `fetchedAt` 갱신 |
| 좌표/키워드 목록 | Redis | 파라미터 해시 키, 5~10분 |
| 축제 | Redis | 6~24시간 |
| 여행코스 | Redis+DB | 7일 |

- 상세는 DB 우선 조회 → 없거나 만료 시에만 API 호출 후 upsert.

### 6.2 레이트리밋(쿼터) 가드
- Redis 일일 카운터 `tour:quota:{YYYYMMDD}` INCR. 임계(예 900) 초과 시 캐시 미스는 `503 QUOTA_EXCEEDED` 또는 **stale 캐시 허용** 폴백.
- 사용자별 분당 요청 제한(`@nestjs/throttler`).

### 6.3 에러 표준화
- TourAPI는 정상/에러 응답 형식이 다름(`response` 래퍼 유무) → 내부 예외로 변환, `resultCode==="0000"`만 정상.
- **프로토타입 `server.js`의 nearby/search/detail/festival/course/related 로직이 이 레이어의 검증된 명세.** 그대로 이식.
- 검증 오퍼레이션: `locationBasedList2 / searchKeyword2 / detailCommon2·Intro2·Image2·Info2 / searchFestival2 / areaBasedList2(type=25) / areaCode2 / categoryCode2`.
- **Kakao Local**(결정 B): 일반 상호(카페·식당) 후보 보강, B단계에서 추가. `PlaceCache.source='kakao'`로 흡수.

### 6.4 로깅/관측 (COM-SRV-005)

APM 등 외부 수집 도구 없이, `@nestjs/common`의 기본 `Logger`만으로 MVP 수준 관측성을 확보한다
(winston/pino 등 추가 의존성 없음). 모든 구조화 로그는 메시지 바디를 한 줄 JSON으로 남겨서
나중에 파싱·수집(CloudWatch 등)이 쉽게 한다 — **지금은 stdout까지만, 외부 수집 연동은 후속
과제.**

**무엇을 남기나**
| 지점 | 위치 | 필드 |
| --- | --- | --- |
| 모든 요청 | `RequestLoggerMiddleware`(`src/common/logging/`, 전역 미들웨어) | `requestId`, `method`, `path`, `statusCode`, `responseTimeMs`, `userId`(인증 시) |
| 외부 API 호출(TourAPI/카카오) | `TourApiService.call()` / `KakaoLocalService.searchByCategory()` | `service`, `op`, `params`(마스킹됨), `durationMs`, `success`, `httpStatus`, 실패 시 `error` |
| 모든 예외 | `AllExceptionsFilter`(기존 표준 에러 응답 필터에 통합) | 위 요청 필드 + `code`, `message`, `stack`(앞 6줄만) |

**어디에**: 지금은 stdout만(Docker/journald가 이미 수집 중 — `docker compose logs app` /
`journalctl`). 파일 로테이션·CloudWatch 등 외부 수집은 이번 범위 밖, 트래픽 늘면 검토.

**레벨 구분**: 2xx/3xx → `log`, 4xx → `warn`, 5xx·외부 API 실패 → `error`. **예외**:
`/health`는 인프라 프로브(로드밸런서·모니터링 등)가 매우 자주 찔러서 매번 access log를 남기면
소음만 커짐 — 이 경로만 `debug`로 낮춤(완전히 끄지는 않음, 필요하면 로그 레벨 조정으로 확인
가능).

**requestId 상관관계**: 미들웨어가 요청마다 `requestId`를 생성(또는 `X-Request-Id` 헤더 재사용)해서
`req`에 심고 응답 헤더로도 돌려줌. 에러 필터가 같은 `requestId`를 읽어 로그에 남기므로, 접근
로그와 에러 로그를 `requestId`로 연결해서 원인을 추적할 수 있다. **외부 API 로깅에는 의도적으로
requestId를 안 엮었다** — `TourApiService`/`KakaoLocalService`는 컨트롤러 호출 체인 여러
단계 아래에 있어서 `req`를 자연스럽게 못 받고, 억지로 통과시키려면 비즈니스 로직(서비스 시그니처)을
건드려야 해서 범위를 넘어간다고 판단(대신 `op`+타이밍만으로 어떤 외부 호출이 언제 얼마나
걸렸는지는 항상 알 수 있음).

**민감정보 마스킹** (`src/common/logging/log-format.ts`)
- Authorization 헤더/쿠키는 애초에 로그 대상 필드에 안 넣음(요청 로그는 method/path/status/
  시간/requestId/userId만 남기고 헤더 전체를 로그하지 않음).
- 외부 API 로그는 URL 전체(`serviceKey` 등 인증정보 포함)를 절대 안 남기고, `op`+파라미터만
  남김 — 파라미터도 `maskSensitiveParams()`가 이름에 `token`/`secret`/`password`/`api key`/
  `service key` 등이 들어간 필드를 자동으로 `***` 처리.
- 에러 상세(외부 API 응답 본문 등)는 `summarizeErrorDetail()`을 거쳐 쿼리스트링에 섞인 키 패턴을
  마스킹하고 300자로 길이도 제한 — 원문 그대로 로그에 안 남김.

---

## 7. 내부 REST API 명세 (v1)

**공통:** Base `/api/v1`, 인증 시 `Authorization: Bearer <access>`.
**표준 에러:** `{ "error": { "code": "...", "message": "...", "detail": null } }`
코드: 400 VALIDATION · 401 UNAUTHORIZED · 403 FORBIDDEN · 404 NOT_FOUND · 429 RATE_LIMITED · 502 TOUR_UPSTREAM · 503 QUOTA_EXCEEDED

```
# 인증/계정
POST   /auth/signup                이메일·닉네임·비번
POST   /auth/login                 → {access, refresh}
POST   /auth/kakao                 카카오 소셜 로그인
POST   /auth/refresh
GET    /users/me
PUT    /users/me/profile           온보딩 태그 저장
DELETE /account                    계정+데이터 삭제

# 장소 (프록시 — 캐시 경유)   ← 프로토타입 /api/* 와 1:1
GET    /places/nearby?lat&lng&radius&type    locationBasedList2 (+Kakao 병행 옵션)
GET    /places/search?q&type                 searchKeyword2
GET    /places/:contentId?contentTypeId      detailCommon2+Intro2+Image2(+related/course)
GET    /festivals?date&areaCode              searchFestival2
GET    /courses?areaCode                     areaBasedList2(type=25)
GET    /meta/areas                           areaCode2 (상시 캐시)
GET    /meta/categories                      categoryCode2

# 여행 기록
POST   /trips                      Start
PATCH  /trips/:id/end              END
GET    /trips                      내 여행 목록
GET    /trips/:id                  타임라인(정렬된 items)
PATCH  /trips/:id                  제목·공개범위 수정
DELETE /trips/:id
POST   /trips/:id/items            기록 추가 + 장소 자동매칭
DELETE /trips/:id/items/:itemId    개별 기록 삭제(위치 삭제 포함)

# 미디어
POST   /media/upload-url           presigned 발급 + Media(pending)
POST   /media/:id/complete         업로드 완료 → 인코딩 큐잉

# 피드 / 소셜
GET    /feed/me                    개인 피드
GET    /feed/public?area&sort=recent   공개 숏폼(최신성 랭킹 + 지역)
POST   /trips/:id/likes            좋아요 토글
POST   /trips/:id/comments  GET /trips/:id/comments  DELETE /comments/:id
POST   /saves                      장소 찜(북마크)

# 추천
GET    /recommend                  프로필+위치+시간 기반 카드 N개
GET    /recommend/now              "지금 갈 만한 곳"
POST   /behaviors                  행동 로그 적재(2단계용)

# 모더레이션 (앱스토어 게이트)
POST   /reports  POST /blocks  DELETE /blocks/:id  POST /inquiries
```

> **공개범위·차단 강제:** 모든 피드/댓글/상세 조회에서 ① `Block` 상호 차단 제외 ② `visibility='public'`만 노출(친구공개는 후순위). 서비스 레이어 공통 필터로 구현.

---

## 8. 추천 서비스 (규칙 기반 1단계 — ML 없이)

```
후보 수집(TourAPI/Kakao: 위치·지역·카테고리) → 점수화 → 다양성 정렬 → 상위 N
```
점수 = 가중합 (기획 02_AI §6 가중치): 지역 30 · 장소 25 · 스타일 20 · 동선 20 · 인기 5.
- **LLM 후보 생성 금지** — "추천 이유·코스 요약·Q&A"만(RAG로 API 결과 주입). Phase 후반.
- 온보딩 태그 ↔ TourAPI `cat1~3`/`contentTypeId` 매핑은 [02_FEASIBILITY §3](./02_FEASIBILITY.md).

---

## 9. 인증·개인정보·보안 (03_PRIVACY_SECURITY 반영)

- **JWT** access+refresh 회전, 비번 bcrypt.
- **위치 최소수집:** 촬영/선택 장소 중심 저장, 상시 추적 없음. 개별 위치 삭제 API 제공.
- **공개범위:** `visibility` private 기본 → 피드 쿼리 강제 필터.
- **약관동의 버전 기록**(`UserAgreement`), 필수/선택 서버 검증.
- **파기:** 탈퇴 시 마킹 → 배치로 S3 미디어+개인정보 하드삭제.
- **키 보호:** TourAPI·Kakao·S3 키는 `.env`/시크릿 매니저. 로그·응답 노출 금지.
- (강화) 좌표 UID 분리 암호화(`record_geo`), 행동로그 가명화 — 후순위.

---

## 10. 설정·배포

```
# .env (@nestjs/config)
DATABASE_URL=postgresql://...        REDIS_URL=redis://...
TOUR_API_KEY=...  KAKAO_REST_KEY=...  JWT_SECRET=...
S3_ENDPOINT/S3_BUCKET/S3_KEY/S3_SECRET  CLOUDFRONT_URL=...
```
- `docker-compose`: api + postgres(PostGIS) + redis + **minio**(로컬 S3 대체). 로컬=운영 동형.
- Prisma migrate로 §3 스키마 관리. 헬스체크 `GET /health`(DB/Redis/키 유효성).
- 배포: MVP는 Railway/Render(앱) + S3(미디어), 확장 시 AWS ECS 이관.

---

## 11. 백엔드 MVP 우선순위 (작업 순서)

| 순서 | 작업 | 산출/비고 |
| --- | --- | --- |
| **B1** | 스캐폴딩(NestJS+Prisma+Docker) + `/health` | 실행되는 빈 서버 |
| **B2** | 외부 API 연동+캐시+쿼터, `/places·/meta·/festivals·/courses` | 프로토타입 이식 → **즉시 통합 데모** |
| **B3** | 인증(회원/카카오/JWT)+프로필+**약관동의 기록** | 컴플라이언스 조기 반영 |
| **B4** | 여행 세션·기록+Geo 자동매칭, `/trips` | |
| **B5** | **미디어 presigned+ffmpeg 인코딩+CDN** | ⚠️ 최우선 리스크 — B2와 병행 착수 권장 |
| **B6** | 피드 이원화(개인/공개)+좋아요·댓글·찜 | |
| **B7** | **차단·신고·문의·계정삭제** | 출시 전 필수(B6와 함께 나가야 심사 통과) |
| **B8** | 규칙기반 추천+행동로그 | |
| **B9~** | (후순위) 친구공개·그룹 공동편집(WS)·혼잡도/날씨·LLM 설명 | 결정 C·비전 |

> **핵심:** ① **B5 미디어 파이프라인**을 초반에 뚫어 최상위 리스크 제거. ② **B7(차단/신고/삭제)는 공개 피드(B6)와 반드시 동반** — 앱스토어 게이트.
> B1~B2가 끝나면 프로토타입 프론트를 이 서버로 갈아끼워 바로 통합 데모 가능(엔드포인트 1:1 대응).

---

## 12. 프로토타입과의 매핑
| 프로토타입 `server.js` | 이 백엔드 |
| --- | --- |
| `/api/nearby` | `GET /api/v1/places/nearby` |
| `/api/search` | `GET /api/v1/places/search` |
| `/api/detail` | `GET /api/v1/places/:contentId` |
| `/api/festival` | `GET /api/v1/festivals` |
| `/api/course` | `GET /api/v1/courses` |

프로토타입은 **검증된 요청/응답 계약의 참조 구현**. 이 계약을 유지하면 프론트 수정이 최소화된다.
