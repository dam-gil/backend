# Triplog Backend

위치기반 **여행기록 · 3~5초 숏폼 소셜 · 규칙기반 여행 추천** 서비스의 백엔드 API.
한국관광공사 TourAPI를 후보 소스로 쓰고, 여행 기록을 타임라인으로 정리하며, 공개 피드·소셜·모더레이션·다축 추천을 제공한다.

> **상태:** 핵심 도메인 **B1~B8 구현·검증 완료** (스캐폴딩 · TourAPI 연동 · 인증 · 여행기록 · 미디어 · 피드/소셜 · 모더레이션 · 추천). 로컬(PGlite/s3rver)에서 실 DB·실 API·실 영상으로 end-to-end 검증. 배포는 미진행.

---

## 기술 스택

| 레이어 | 사용 |
| --- | --- |
| 런타임/프레임워크 | Node.js 24 · **NestJS 11** (Express) |
| ORM/DB | **Prisma 6** · PostgreSQL(PostGIS 예정) |
| 인증 | JWT(access/refresh) · bcryptjs |
| 외부 API | 한국관광공사 **TourAPI(KorService2)** — Node 내장 fetch |
| 미디어 | S3(presigned) · **ffmpeg**(트랜스코딩/썸네일) |
| 캐시/큐 | Redis(선택, 없으면 graceful) · (운영) BullMQ |
| 문서 | **Swagger UI** (`/docs`) |

---

## 구현 현황

| 단계 | 도메인 | 핵심 |
| --- | --- | --- |
| **B1** | 스캐폴딩 | `/health`, 전역 프리픽스 `/api/v1`, 표준 에러 필터, BigInt 직렬화 |
| **B2** | TourAPI 연동 | `/places · /festivals · /courses · /meta` + 캐시·일일 쿼터 가드 |
| **B3** | 인증·계정 | 이메일 가입/JWT/프로필/계정삭제 + **약관동의 이력** |
| **B4** | 여행 세션·기록 | `/trips` Start/END/타임라인 + **위치 자동 장소매칭** |
| **B5** | 미디어 | presigned 업로드 → ffmpeg 트랜스코딩+썸네일 → ready (3~5초 검증) |
| **B6** | 피드·소셜 | 개인/공개 피드, 좋아요·댓글·찜, 공개범위+양방향 차단 강제 |
| **B7** | 모더레이션 | 신고(상태머신)·차단·문의 + 계정·데이터 하드삭제(S3 포함) |
| **B8** | 추천 | 다축 규칙 점수(테마·지역·동행·계절·시간·접근·비용·인기) + 코스 다양성 + 이유 |

전체 엔드포인트·요청/응답 스키마는 서버 실행 후 **[Swagger UI `/docs`](#api-문서)** 에서 확인.

### 주요 엔드포인트 요약

```
# 공개
GET  /health
GET  /api/v1/places/nearby · /places/search · /places/:contentId
GET  /api/v1/festivals · /courses · /meta/areas · /meta/categories
POST /api/v1/auth/signup · /auth/login · /auth/refresh

# 인증(Bearer)
GET/PUT/DELETE /api/v1/users/me · /users/me/profile
POST/GET/PATCH/DELETE /api/v1/trips ...          # 여행 세션·기록·타임라인
POST /api/v1/media/upload-url · /media/:id/complete · GET /media/:id
GET  /api/v1/feed/me · /feed/public
POST /api/v1/trips/:id/likes · /trips/:id/comments · /saves
GET  /api/v1/recommend · /recommend/now          # 다축 추천(이유 포함)
POST /api/v1/behaviors                            # 행동로그(수집만)
POST /api/v1/blocks · /reports · /inquiries       # 모더레이션
DELETE /api/v1/account                            # 계정+데이터 삭제
```

---

## 로컬 실행

이 저장소는 **설치 0 대체 인프라**로 바로 돌릴 수 있다(로컬에 docker/postgres/redis 불필요).
PGlite(WASM Postgres)와 s3rver(S3 목)로 실 DB·실 S3 흐름을 재현한다.

```bash
npm install

# 인프라 (각각 별도 터미널, Ctrl+C 종료)
node scripts/dev-db.mjs      # :5432  PGlite (데이터 → .pglite/)
node scripts/dev-s3.mjs      # :9000  s3rver (자격증명 S3RVER/S3RVER, 데이터 → .s3/)

cp .env.example .env         # TOUR_API_KEY 등 값 채우기
npm run db:push              # 스키마 반영 (최초 1회)
npm run start:dev            # :3100  → 확인: curl localhost:3100/health
```

- 앱 포트 **3100** (3000은 로컬 타앱 점유 가정) · Redis는 선택(없으면 캐시/쿼터 graceful 비활성)
- 운영은 실 **PostgreSQL(PostGIS) · Redis · AWS S3/CloudFront** 로 교체. 동형 인프라는 `docker-compose.yml`(postgres·redis·minio) 참고.

### 대체 인프라 매핑

| 로컬(설치 0) | 운영 |
| --- | --- |
| PGlite (`dev-db.mjs`) | PostgreSQL + PostGIS |
| s3rver (`dev-s3.mjs`) | AWS S3 + CloudFront |
| ffmpeg-static(번들) · 인라인 인코딩 | ffmpeg 워커 / MediaConvert · BullMQ+Redis 큐 |

---

## API 문서

서버 실행 후 브라우저에서:

```
http://localhost:3100/docs
```

- 39개 엔드포인트가 도메인 태그로 그룹핑, DTO 스키마 자동 문서화(`@nestjs/swagger` CLI 플러그인).
- 인증 API 테스트: `POST /auth/login` 실행 → `access` 토큰을 우측 상단 **Authorize** 에 입력 → 이후 Bearer 자동 첨부.
- OpenAPI JSON: `GET /docs-json`.

---

## 데이터 모델 (요약)

`prisma/schema.prisma` — `User`/`UserProfile`/`UserAgreement` · `Trip`/`TripItem`/`Media` · `PlaceCache` · `Like`/`Comment`/`SavedPlace` · `Block`/`Report`/`Inquiry` · `BehaviorLog`.
공개범위는 `Visibility` enum **2단계(private/public)** — 친구공개는 값만 추가하는 무손실 확장.

---

## 환경 변수 (`.env.example` 참고)

| 키 | 용도 |
| --- | --- |
| `PORT` | 앱 포트(기본 3100) |
| `DATABASE_URL` | PostgreSQL/PGlite 접속 |
| `REDIS_URL` | Redis(선택) |
| `TOUR_API_KEY` | 한국관광공사 서비스키(서버 전용) |
| `KAKAO_REST_KEY` | Kakao Local/로그인 (선택, 후속) |
| `JWT_SECRET` / `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL` | 토큰 |
| `S3_ENDPOINT` / `S3_BUCKET` / `S3_ACCESS_KEY` / `S3_SECRET_KEY` / `S3_REGION` / `CLOUDFRONT_URL` | 미디어 저장/배포 |
| `ADMIN_USER_IDS` | 신고 상태변경 운영자(쉼표구분 user id) |

> 키는 `.env`(gitignore)에만. 코드/문서/커밋에 하드코딩 금지.

---

## 프로젝트 구조

```
src/
├─ main.ts · app.module.ts        부트스트랩 · Swagger(/docs)
├─ common/    auth(가드/데코) · cache · filters(에러표준화) · moderation(차단필터)
├─ integrations/  tour-api · s3
├─ prisma · redis · health
└─ modules/   auth · users · trips · media · places · feed · social · moderation · recommend
prisma/schema.prisma · scripts/dev-db.mjs · scripts/dev-s3.mjs · docker-compose.yml
```

---

## 검증

각 단계는 로컬 PGlite/s3rver + 실 TourAPI로 end-to-end 확인:
- **B2/B8** 실 TourAPI (nearby·검색·축제·상세 병합 / 경북·경주 추천 코스)
- **B3/B4** DB e2e (가입→로그인→프로필→여행 Start→위치매칭→타임라인→삭제)
- **B5** 실영상 (4초→ready, 10초→failed, S3 original/play/thumb)
- **B6/B7** 다계정 e2e (피드 공개범위·좋아요/댓글 카운트·차단 제외·신고 상태머신·계정 purge)

---

## 남은 작업

- 카카오 **Local 연동**(카페·맛집 후보 밀도) · **소셜 로그인** (`.env`에 `KAKAO_REST_KEY` 입력 후)
- 미디어 **BullMQ 큐잉**(현재 인라인) · CloudFront · 미디어↔기록 연결
- `place_cache` 미러 적재(추천 축 영속화·쿼터 절감)
- 배포/CI (실 PostgreSQL/Redis/S3 + 공용 URL)
- 후순위: 친구공개 · 실시간 공동편집 · LLM 추천이유(후보는 API·설명만)
