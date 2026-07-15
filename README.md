# Triplog Backend (NestJS)

백엔드 빌드. 설계는 [`../docs/04_BACKEND_DESIGN.md`](../docs/04_BACKEND_DESIGN.md), 순서는 [`../docs/03_TODO.md`](../docs/03_TODO.md) (B1~B9).

## 스택
NestJS · Prisma · PostgreSQL(PostGIS) · Redis · (예정) BullMQ/ffmpeg · S3/CloudFront

## 시작하기

```bash
# 1) 의존성
npm install

# 2) 로컬 인프라 (docker 필요)
docker compose up -d          # postgres(5432) · redis(6379) · minio(9000/9001)

# 3) DB 마이그레이션 + Prisma 클라이언트
cp .env.example .env          # 필요 시 값 수정 (TOUR_API_KEY 등)
npm run prisma:migrate        # 최초 스키마 반영
npm run prisma:generate

# 4) 서버 실행
npm run start:dev             # http://localhost:3000  (health: /health)
```

> 인프라가 없어도 서버는 부팅되며 `GET /health` 가 각 의존성 상태(`up/down`)를 보고한다.

### docker 없이 로컬 DB (PGlite)
docker/postgres 설치가 어려우면 **PGlite(WASM Postgres, 설치 0)** 로 대체한다.

```bash
npm run db:dev     # 터미널 A: PGlite Postgres 를 127.0.0.1:5432 에 노출 (Ctrl+C 종료)
npm run db:push    # 터미널 B: 스키마를 DB 에 반영 (prisma db push)
npm run start:dev  # 앱 실행 → /health 의 db=up
```
데이터는 `backend/.pglite/` 에 영속(gitignore). 진짜 postgres 를 쓸 수 있으면 `docker compose up -d` 를 우선한다.
> PGlite 는 로컬 검증용 대체재이며, 운영은 PostgreSQL(PostGIS) 을 쓴다.

## 현재 구현
**B1 스캐폴딩**
- `GET /health` — DB/Redis/TourAPI 키 상태 리포트 · 전역 프리픽스 `/api/v1`(health 제외)
- Prisma 스키마 `prisma/schema.prisma`(docs §3 전 모델) · CORS · ValidationPipe · BigInt JSON 직렬화

**B2 TourAPI 연동 레이어** (라이브 검증 완료)
- `GET /api/v1/places/nearby?lat&lng&radius&type` — 좌표 주변(거리순)
- `GET /api/v1/places/search?q&type` — 키워드 검색
- `GET /api/v1/places/:contentId?contentTypeId` — 상세(개요+운영정보+이미지+연관+코스 병합)
- `GET /api/v1/festivals?date&areaCode` · `GET /api/v1/courses?areaCode`
- `GET /api/v1/meta/areas` · `GET /api/v1/meta/categories`
- Redis 캐시(TTL 차등) + 일일 쿼터 가드(Redis 없으면 graceful) · 표준 에러 `{error:{code,message,detail}}`

```bash
# 예시
curl -G localhost:3100/api/v1/places/search --data-urlencode "q=경복궁"
curl "localhost:3100/api/v1/places/nearby?lat=37.795&lng=128.8969&radius=2000"
```

**B3 인증·계정** (코드 완료 / DB 흐름은 docker 후 검증)
- `POST /api/v1/auth/signup` — 이메일·비번·닉네임 + `agreements`(terms/privacy/age14 필수) → `{access, refresh}`
- `POST /api/v1/auth/login` · `POST /api/v1/auth/refresh`
- `GET /api/v1/users/me` · `PUT /api/v1/users/me/profile` · `DELETE /api/v1/users/me` (Bearer 필요)
- JWT(access/refresh) · bcryptjs · 약관동의 이력(`UserAgreement`) · Prisma 에러 표준화
- TODO: `POST /auth/kakao` (Kakao 키 설정 후)

**B4 여행 세션·기록** (DB end-to-end 검증)
- `POST /trips`(Start) · `PATCH /trips/:id/end`(END) · `GET /trips` · `GET /trips/:id`(타임라인)
- `PUT /trips/:id`(제목·공개범위) · `DELETE /trips/:id`(기록 cascade)
- `POST /trips/:id/items` — 기록 추가 + **위치 자동 장소매칭**(B2 `locationBasedList2` 반경 500m)
- `DELETE /trips/:id/items/:itemId` — 개별 기록/위치 삭제 · 소유권 강제(남의 여행 404)

**B5 미디어 파이프라인** (실영상 end-to-end 검증)
- `POST /api/v1/media/upload-url` — `{mime,bytes}` → presigned PUT URL + Media(pending)
- `POST /api/v1/media/:id/complete` — 업로드 완료 → ffmpeg 트랜스코딩+썸네일 (인라인; 운영은 BullMQ)
- `GET /api/v1/media/:id` — 상태(`pending/encoding/ready/failed`)·재생URL·썸네일·길이
- 영상 3~5초 검증, S3(로컬 s3rver) 저장. **로컬 S3:** `node scripts/dev-s3.mjs`(9000, 자격증명 `S3RVER/S3RVER`)

## 디렉토리
```
src/
├─ main.ts            부트스트랩
├─ app.module.ts
├─ prisma/            PrismaService(+Module)
├─ redis/             RedisService(+Module)
└─ health/            /health
prisma/schema.prisma  DB 스키마
docker-compose.yml    postgres·redis·minio
```

## 다음 (B2~)
- B2 `integrations/tour-api` — 프로토타입 `server.js` 로직 이식 + 캐시/쿼터, `/places·/meta·/festivals·/courses`
- B3 인증(카카오·JWT)+약관동의 · B4 여행 세션 · **B5 미디어 파이프라인(최우선 리스크)**
