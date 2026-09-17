# Damgil 백엔드 배포 (AWS EC2 단일 인스턴스)

> 기준일: 2026-08-04(TR-SRV-001 미디어 S3 반영) · 대상: `triplog/backend/` 배포 전반
> 방식: **AWS EC2 1대에 앱+PostgreSQL+Redis 를 Docker Compose로.** 관리형 RDS/ElastiCache 안 씀(최소요금).
> 미디어는 전용 비공개 S3 버킷(`triplog-media-205474063205`, §3-2)에 저장 — presigned PUT/GET, EC2 인스턴스 역할로 접근.

---

## 1. 인프라 현황

| 리소스 | 값 |
| --- | --- |
| 리전 | ap-northeast-2(서울) |
| EC2 | `i-08a0540bb62b502b7` (t4g.small, Ubuntu 24.04 LTS arm64) |
| Elastic IP | `43.201.230.238` |
| 키페어 | `triplog-key` (로컬 `~/.ssh/triplog-key.pem`, git 밖) |
| 보안그룹 | `triplog-ec2-sg` — SSH(22) 관리자 IP만, HTTP(80)/HTTPS(443) 개방 |
| S3 백업 버킷 | `triplog-backups-205474063205` (비공개, 버저닝, SSE-AES256, 라이프사이클 14일) |
| S3 미디어 버킷 | `triplog-media-205474063205`(ap-northeast-2, TR-SRV-001, 2026-08-04) — Block Public Access 전부 ON, SSE-S3(AES256). ⚠️ 버저닝 아직 미적용 — TR-SRV-007(미디어 정리·백업) 배포 시 버저닝 활성화 + noncurrent 버전 3일 lifecycle 규칙 필요(정리 스크립트가 지운 파일을 짧은 기간 복구 가능하게 하는 용도, 계정삭제 purge는 `deletePrefixAllVersions()`로 버저닝 여부와 무관하게 항상 완전삭제라 프라이버시엔 영향 없음) |
| IAM | `triplog-ec2-backup-role` → 인스턴스 프로파일 `triplog-ec2-backup-profile`(EC2에 연결됨). inline policy 2개: `triplog-s3-backup-access`(백업 버킷 전용) + `triplog-s3-media-access`(미디어 버킷 전용, TR-SRV-001 신규 추가) — 각각 자기 버킷에만 `s3:ListBucket`/`PutObject`/`GetObject`/`DeleteObject`, 정적 액세스키 없음(전부 인스턴스 역할) |
| 태그 | 전부 `Project=triplog` — 계정 내 다른 프로젝트(stockpia 등) 리소스와 분리 |

**접속**: `ssh -i ~/.ssh/triplog-key.pem ubuntu@43.201.230.238`

---

## 2. 배포 구조

```
EC2 (~/triplog-backend/)
├─ Dockerfile                  # node:22-bookworm-slim, nest build → dist/src/main.js
├─ docker-compose.prod.yml     # app + db(postgres:16-alpine) 2개만
├─ .env                        # 서버에만 존재, git 밖(시크릿)
└─ scripts/deploy/
   ├─ backup-postgres.sh              # 일일 백업(cron)
   ├─ install-backup-cron.sh          # 백업 스크립트+cron 설치
   ├─ restore-postgres.sh             # 복원 리허설/실복구
   └─ install-media-cleanup-cron.sh   # TR-SRV-007 — 미디어 정리(scripts/media-cleanup.ts) cron 설치
```

**TR-SRV-007 배포 시 적용 필요** (코드는 머지돼도 아래 두 가지는 별도 인프라 작업):
1. `triplog-media-205474063205` 버킷 버저닝 활성화 + noncurrent 버전 3일 후 만료되는 lifecycle 규칙 추가(§1 표 참고).
2. `sudo ./scripts/deploy/install-media-cleanup-cron.sh` 로 정리 cron 등록(매일 04:00 KST, `backup-postgres.sh`의 03:00 KST 다음 시간대).

- `db` 컨테이너는 named volume(`triplog-backend_pgdata`)로 영속화, 외부 미노출(호스트 포트 매핑 없음).
- `app` 컨테이너는 `127.0.0.1:3100`에만 바인딩 — 외부에서 3100 직접 접근 불가, Caddy가 80/443에서 리버스 프록시.
- **배포는 AI-SRV-017(2026-08-03)부터 GitHub Actions 자동화**(§7 참고) — `main` 에 push 되고 테스트·
  staging 검증을 통과하면 자동 배포. 수동 배포가 필요할 때(CI 없이 급하게)만 아래 절차:
  ```bash
  rsync -az -e "ssh -i ~/.ssh/triplog-key.pem" \
    --exclude node_modules --exclude .git --exclude dist --exclude .env \
    ./ ubuntu@43.201.230.238:~/triplog-backend/
  ssh -i ~/.ssh/triplog-key.pem ubuntu@43.201.230.238 \
    'cd ~/triplog-backend && sudo bash scripts/deploy/deploy.sh manual-$(date +%s)'
  ```
  (`scripts/deploy/deploy.sh` 가 빌드→마이그레이션→교체→헬스체크→실패 시 자동 롤백까지 다 함 — CI 가 SSH 로 호출하는 것과 동일한 스크립트.)
- **⚠️ `.env`만 바꾸고(코드 변경 없이) 컨테이너만 재기동하고 싶을 때, `DEPLOY_TAG` 없이 그냥
  `docker compose up -d app` 를 실행하면 안 됨** — `image: triplog-backend-app:${DEPLOY_TAG:-latest}`
  라 `latest` 로 조용히 폴백되는데, `latest` 는 AI-SRV-017 롤백 태깅 체계 도입 이후로 갱신된 적이 없어
  옛날 이미지(2026-08-04 카카오 OAuth 라우트 도입 전, 실측: 전체 라우트 404)로 떨어짐. 반드시
  `.last_good_tag` 값을 읽어서 명시:
  ```bash
  GOOD_TAG=$(ssh ... 'cat ~/triplog-backend/.last_good_tag')
  ssh ... "cd ~/triplog-backend && sudo DEPLOY_TAG=$GOOD_TAG docker compose -f docker-compose.prod.yml up -d app"
  ```
  (이미지 재사용이라 재빌드 없이 수 초 내 재기동 — `.env` 는 `env_file:` 로 컨테이너 시작 시점에
  다시 읽히므로 이걸로 충분, `deploy.sh` 를 다시 돌릴 필요 없음.)
- 스키마 변경: **`prisma migrate deploy`**(AI-SRV-017 로 `db push` 에서 전환 완료, §7-2 참고) — 배포
  스크립트가 매번 자동 실행. 로컬에서 스키마를 바꾸면 `npx prisma migrate dev --name <설명>` 으로
  마이그레이션 파일을 만들어 커밋하면 됨(`migrate dev` 는 로컬 전용, 운영엔 `migrate deploy` 만 씀).

---

## 3. 시크릿

서버 `~/triplog-backend/.env`에만 존재(git 커밋 금지, `.gitignore` 처리됨). `.env.example` 대비 이번 배포에서 실제로 채운 값:

| 변수 | 값 | 비고 |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | 랜덤 32byte hex | `openssl rand -hex 24`로 서버에서 직접 생성, 로컬로 전송 안 함 |
| `DATABASE_URL` | `postgresql://triplog:<위 값>@db:5432/triplog` | 컴포즈 내부 네트워크의 `db` 호스트명 사용 |
| `JWT_SECRET` | 랜덤 96byte hex | 로컬 dev의 `change-me-in-prod` 아님, 서버 전용 신규 생성 |
| `TOUR_API_KEY` | 로컬 dev와 동일 실키 | data.go.kr 서비스키 |
| `KAKAO_REST_KEY` | 실키 발급 완료 | 카카오 Local 검색 + 카카오 로그인(토큰 방식·서버 OAuth 둘 다) client_id 로 겸용 |
| `KAKAO_CLIENT_SECRET` | 실키(카카오 콘솔에서 발급) | 서버 OAuth(`GET /auth/kakao/callback`) 토큰 교환용. 07_NEXT_STEPS A-3 |
| `KAKAO_REDIRECT_URI` | `https://dam-gil.duckdns.org/api/v1/auth/kakao/callback` | 카카오 콘솔 Redirect URI 와 문자 그대로 일치해야 함 |
| `ADMIN_USER_IDS` | `26` | 운영자 계정 id. 신고함 조회·상태변경·콘텐츠 숨김·사용자 정지 권한(AdminGuard). 2026-09-17 실측 확인 |

| `S3_BUCKET` | `triplog-media-205474063205` | TR-SRV-001(2026-08-04) 운영 미디어 버킷 |
| `S3_REGION` | `ap-northeast-2` | |
| `S3_FORCE_PATH_STYLE` | `false` | 실 AWS S3 는 가상호스트 방식 — 로컬 s3rver(`true`)와 반대 |

`S3_ACCESS_KEY`/`S3_SECRET_KEY`는 **의도적으로 안 넣음** — `S3Service`가 accessKey 미설정 시 `credentials`를 아예 생략해서 AWS SDK 기본 자격증명 체인(EC2 인스턴스 역할, `triplog-ec2-backup-role`의 `triplog-s3-media-access` inline policy)에 위임한다. 정적 키를 서버에 두지 않기 위한 설계. Redis 는 AI-SRV-005(2026-08-03)로 배포 완료(`docker-compose.prod.yml` 의 `redis` 서비스) — `/health` 의 `redis: up`.

### 3-1. 카카오 로그인 — 두 경로(2026-08-04, 07_NEXT_STEPS A-3 해소)

| 경로 | 엔드포인트 | 대상 | 흐름 |
| --- | --- | --- | --- |
| **토큰 방식**(기존) | `POST /auth/kakao` | 모바일 앱(카카오 SDK 로 이미 액세스 토큰을 들고 있음) | 클라이언트가 토큰을 body 로 전달 → `kapi.kakao.com/v2/user/me` 조회 → find-or-create |
| **서버 OAuth**(신규) | `GET /auth/kakao/login` → `GET /auth/kakao/callback` | 브라우저(프론트 없이도 검증 가능) | `/login` 이 카카오 인가 화면으로 302 → 로그인·동의 후 `/callback` 으로 `code` 전달 → 서버가 `kauth.kakao.com/oauth/token` 으로 code→토큰 교환 → 이후 토큰 방식과 동일 코드 경로(`fetchKakaoProfile`/find-or-create) 재사용 |

두 경로 모두 `provider='kakao'`+`providerId` 로 같은 사용자 정체성을 쓴다(어느 경로로 가입했든 재로그인은 다른 경로로 해도 같은 계정으로 매칭). 신규가입 시 필수 약관(terms/privacy/age14) 동의가 없으면 이메일 가입과 동일하게 거부 — 서버 OAuth 는 GET 리다이렉트라 body 가 없으므로 `/auth/kakao/login?terms=true&privacy=true&age14=true` 처럼 쿼리파라미터로 받아 Redis 에 10분간 보관(`state` 토큰으로 연결, 콜백에서 1회용으로 소비) 후 넘긴다. 이미 가입된 사용자는 파라미터 없이 `/auth/kakao/login` 만 방문하면 됨.

**브라우저로 검증하는 법**: `https://dam-gil.duckdns.org/api/v1/auth/kakao/login?terms=true&privacy=true&age14=true` 를 직접 주소창에 입력 → 카카오 로그인·동의 화면 → 완료되면 콜백 페이지에 JWT(`{access, refresh}`)가 JSON 으로 그대로 표시됨(프론트 없음 — 프론트 생기면 그쪽 페이지로 리다이렉트하도록 바꿀 예정). 그 `access` 토큰으로 Swagger `/docs` 의 Authorize 버튼에 넣으면 `/users/me` 등 인증 API 확인 가능.

### 3-2. 미디어 저장소 — 운영 S3(TR-SRV-001, 2026-08-04)

로컬(s3rver)과 운영(실 AWS S3)을 **코드 분기 없이 env 값만으로** 전환 — `S3Service`가 `S3_ENDPOINT` 유무로 커스텀/AWS 기본 엔드포인트를 가르고, `S3_ACCESS_KEY` 유무로 정적 자격증명/인스턴스 역할을 가른다(둘 다 §3 표 참고).

| 항목 | 값 |
| --- | --- |
| 버킷 | `triplog-media-205474063205`(ap-northeast-2) |
| 공개 접근 | 완전 차단(Block Public Access 4항목 전부 ON) — 직접 URL 접근 시 403 확인됨(2026-08-04 실측) |
| 암호화 | SSE-S3(AES256) 기본 적용 |
| 접근 방식 | **presigned URL 전용** — 업로드는 `POST /media/upload-url`(presigned PUT), 조회는 `GET /media/:id`(`S3Service.presignGet`, 응답의 `url`/`thumbUrl`이 presigned GET) |
| 객체 구조 | `media/{userId}/{mediaId}/original.{ext}`(+ 인코딩 성공 시 `play.mp4`/`thumb.jpg`) — 계정삭제 purge(`deletePrefix('media/{userId}/')`)와 정합 |
| IAM | 정적 키 없음 — EC2 인스턴스 역할(`triplog-ec2-backup-role` + `triplog-s3-media-access` inline policy, 이 버킷에만 scope)로 접근 |

**실측 검증(2026-08-04, 운영)**: 사진(jpg)·영상(mp4) 둘 다 presigned PUT으로 실제 버킷에 업로드(200) → presigned GET으로 원본 바이트 그대로 다운로드 성공(byte-identical 확인) → 직접 URL(비서명) 접근 403 → 계정삭제 시 해당 유저의 객체 전부 purge(`s3Objects` 카운트로 확인, DB `media` 행도 함께 삭제) → 로컬 s3rver 흐름(업로드→인코딩→조회)도 무회귀 확인.

**⚠️ 알려진 한계(이번 범위 밖, TR-SRV-003/004로 분리)**: 이번 태스크는 "저장·업로드·조회"까지만 — 인코딩(ffmpeg)은 손대지 않음. 검증 중 두 가지 **기존(B5) 인코딩 파이프라인 결함**을 발견함(내 코드 변경과 무관, 원본 저장/조회 자체는 정상):
- 운영 컨테이너(arm64/t4g.small)에 `ffprobe-static`의 arm64 바이너리가 없어 `spawn .../ffprobe-static/bin/linux/arm64/ffprobe ENOENT`로 **모든 영상 인코딩이 실패**(원본은 정상 저장·조회됨, `status`만 `ready`에 못 이름).
- 사진 썸네일이 `fluent-ffmpeg`의 `.screenshots()`를 쓰는데, 이 메서드는 duration 기반 타임스탬프 계산이 필요해서 정지 이미지엔 항상 "Could not get input duration" 로 실패(로컬 s3rver 환경에서도 동일 재현 — 운영만의 문제 아님).

둘 다 `POST /media/:id/complete` 이후의 인코딩 단계 문제라 `GET /media/:id`가 `status=failed`를 반환하지만, 원본 객체 자체는 S3에 안전하게 저장돼 있고 presigned GET으로 조회 가능함(위 실측 참고). TR-SRV-003/004에서 arm64 바이너리 설치(또는 x86 빌드 스테이지 분리)와 사진 썸네일 로직(`screenshots` 대신 `-vframes 1` 방식 등)을 함께 고쳐야 함.

### 3-3. 업로드 보안 검증(TR-SRV-002, 2026-08-04)

presigned PUT은 클라이언트→S3 직접 업로드라 백엔드가 바이트를 못 본다 — "어디서 강제하느냐"가 핵심. 로컬 s3rver가 presigned **POST** 의 policy 조건(`content-length-range`/`Content-Type` 등)을 검증하지 않는 것을 확인해서(`node_modules/s3rver/lib/controllers/object.js`의 `postObject`가 `policy` 필드를 `// unimplemented`로 무시), POST+조건 방식은 로컬에서 검증 불가능한 경로가 생겨 **채택하지 않음**. 대신 **presigned PUT 유지 + `complete` 단계 사후검증**으로 로컬/운영이 완전히 같은 코드로 동작하게 함.

| 검증 항목 | 강제 시점 | 방식 |
| --- | --- | --- |
| 인증 | 모든 라우트 | `JwtAuthGuard`(컨트롤러 레벨, 기존부터 적용돼 있었음) — 비인증 401 |
| 본인 경로 | `upload-url` | key(`media/{userId}/...`)를 서버가 JWT의 userId로 직접 결정 — 클라이언트가 못 바꿈 |
| 허용 형식 | `upload-url` | `CreateUploadDto.mime`을 `@IsIn` 화이트리스트로 정확 일치 검사(`media.constants.ts`) — 허용 외 즉시 400 `VALIDATION` |
| 실제 크기 | `complete` | `S3Service.headObject()`로 실제 업로드된 `ContentLength`를 이미지 10MB/영상 50MB 상한과 대조 |
| 실제 Content-Type | `complete` | HEAD 의 `ContentType`이 신고한 mime과 다르면 거부(presigned PUT은 Content-Type을 서명 대상에 안 넣어서 클라이언트가 실제 업로드 시 자유롭게 바꿀 수 있음) |
| 실제 파일 포맷 | `complete` | 앞 16바이트 매직넘버 검사(jpeg/png/webp/mp4·mov) — Content-Type 헤더만 믿으면 확장자를 속인 파일(예: `.exe`를 `image/jpeg`라고 우기는 것)을 못 걸러서 추가함 |

허용 화이트리스트: `image/jpeg`·`image/png`·`image/webp`(최대 10MB), `video/mp4`·`video/quicktime`(최대 50MB) — 숏폼 앱 범위로 좁힘(`video/webm`은 제외, 필요해지면 `media.constants.ts` 상수만 넓히면 됨). 위반 시 S3 객체를 즉시 삭제하고 `Media.status='failed'`로 기록.

**실측 검증(2026-08-04, 로컬+운영 동일 결과)**: 비인증 401 · 허용 외 형식(`image/svg+xml`) 400 `VALIDATION` · 정상 사진/영상 업로드 성공 · 신고 용량보다 실제로 크게 업로드(11MB) 시 400 `FILE_TOO_LARGE`+객체 삭제 확인 · Content-Type 위장(jpeg 신고+실제 png 헤더) 시 400 `MIME_MISMATCH` · 확장자 위장(jpeg 신고+헤더 일치하지만 실제 바이트는 mp4) 시 400 `FORMAT_MISMATCH`.

---

## 2-1. 환경 프로파일 (AI-SRV-001)

> 완료기준: "각 환경이 독립적으로 실행되고 데이터와 설정이 분리된다." 공모전 MVP 규모라 **상시로 떠
> 있는 별도 스테이징 서버는 만들지 않는다** — 대신 설정(.env) 기반으로 3개 프로파일을 정의하고,
> staging 은 "필요할 때 띄웠다 내리는 배포 타깃"으로만 존재한다(추가 인프라 비용 없음).

| 프로파일 | `APP_ENV` | 용도 | 인프라 |
| --- | --- | --- | --- |
| **local** | `local`(기본값) | 개발자 로컬 머신 | PGlite(`npm run db:dev`) + s3rver, `.env` |
| **staging** | `staging` | 배포 전 검증(필요할 때만 기동) | `docker-compose.staging.yml` + `.env.staging`, 별도 DB/컨테이너(운영과 이름 안 겹침) |
| **production** | `production` | 실서비스(EC2 상시 기동) | `docker-compose.prod.yml` + `.env`(운영 서버의 기존 파일명 그대로 유지 — 아래 참고) |

**① 환경 분리 메커니즘**: `src/config/app-env.ts`(`resolveAppEnv()`)가 `process.env.APP_ENV` 를 읽어
3개 값 중 하나로 정규화(모르는 값/미설정은 안전하게 `local`). `src/config/load-env.ts` 가 부팅 최초
시점에 `.env.{APP_ENV}` 를 먼저 읽고 기존 `.env` 로 폴백(하위호환) — `main.ts` 와 `scripts/*.ts` 전부
이 모듈을 통해서만 env 를 로드한다. `/health` 응답에 `appEnv` 필드로 지금 뜬 프로세스가 어느
프로파일인지 바로 확인 가능.

**② DB·키 분리**: 프로파일마다 별도 `DATABASE_URL`(다른 DB 인스턴스 또는 최소 스키마), 별도
`JWT_SECRET`, 가능하면 별도 외부 API 키를 쓴다 — `.env.example` 하나를 세 프로파일에 복사해서
값만 바꿔 쓰는 구조(`.env.local`/`.env.staging`/`.env.production`). **단, 운영(EC2) 서버는 이미
`.env` 라는 파일명으로 굳어져 있고, docker compose 자체의 `${POSTGRES_PASSWORD}` 치환도 그 이름을
자동으로 찾기 때문에 지금 파일명을 그대로 유지**하고 안에 `APP_ENV=production` 한 줄만 추가했다
(파일명을 `.env.production` 으로 바꾸면 compose 변수치환이 깨짐 — 실익 없는 위험이라 안 바꿈).
staging 은 새로 만드는 것이라 처음부터 `.env.staging` + `--env-file` 명시 지정으로 운영과 헷갈릴
여지를 없앴다(아래 "스테이징 실행" 참고).

**③ 테스트 데이터 운영 유입 차단**: `scripts/lib/guard-not-production.ts`(`assertNotProduction()`)를
시드(`regions:seed`)·QA 하네스(`course:*`)·검증(`*:verify`) 스크립트 전부가 시작 직후(DB 접근 전)
호출 — `APP_ENV=production` 이면 즉시 `process.exit(1)`. 운영 컨테이너는 `docker-compose.prod.yml`
이 `APP_ENV: production` 을 직접 고정하므로, `.env` 에 그 줄이 빠져 있어도 가드가 뚫리지 않는다
(이중 안전장치).

**④ 로그 레벨**: `src/config/app-env.ts` 의 `logLevelsFor()` — `production` 은 `error/warn/log` 만,
`local`/`staging` 은 `debug` 까지 추가로 켠다(`main.ts` 가 `NestFactory.create` 의 `logger` 옵션으로
바로 넘김). 배포 정책(운영은 이 문서 §2 rsync+compose 절차, staging 은 아래 절차)도 이 문서가
단일 기준.

**스테이징 실행** (필요할 때만, 상시 기동 아님):
```bash
# EC2 등 배포 대상에서(로컬에서도 가능) — .env.staging 을 미리 채워둔 뒤
docker compose -f docker-compose.staging.yml --env-file .env.staging up -d --build
# 확인 후 정리(볼륨까지 지우려면 -v 추가)
docker compose -f docker-compose.staging.yml down
```
운영과 같은 호스트에서 나란히 띄워도 컨테이너 이름(`triplog-staging-*`)·포트(3101)·볼륨이 전부
분리돼 있어 충돌하지 않는다. **AI-SRV-017(2026-08-03)로 이 프로파일이 실제 CI/CD 파이프라인의
"배포 전 검증" 단계로 편입됨** — 단, 실제로는 EC2 가 아니라 GitHub Actions 러너 자체 안에서
뜨고 검증된 뒤 사라진다(§7-1 참고, EC2 리소스 전혀 안 씀).

---

## 7. CI/CD (AI-SRV-017)

> 완료기준: "검증된 코드만 운영 환경에 배포되고 실패 시 롤백할 수 있다." 워크플로:
> `.github/workflows/deploy.yml`. 단일 EC2 라 k8s/레지스트리 없이 GitHub Actions + SSH 배포 +
> 로컬 이미지 태그 롤백 수준으로(과설계 금지).

### 7-1. 파이프라인 구조 (4단계 — 2026-08-04부터 ①만 자동, ②③④는 전부 수동 트리거)

```
push/PR ──▶ test(①, 자동)     workflow_dispatch(수동) ──▶ staging-verify(②) ──▶ heavy-verify(③)
                                                                    └──────────────▶ deploy-production(④)
```

1. **`test`**(모든 push/PR, 유일하게 자동) — `tsc`/`nest build` + `docker build`(Dockerfile 자체
   검증) + 빈 DB에 `prisma migrate deploy`(마이그레이션이 실제로 깨끗이 적용되는지) +
   `env:verify`/`regions:seed`/`regions:verify`(전부 DB 전용, TourAPI/카카오 안 씀 — push/PR
   마다 돌아도 쿼터 소모 0).
2. **`staging-verify`**(`workflow_dispatch` 수동 전용) — `docker-compose.staging.yml` 자체(배포
   아티팩트)가 실제로 빌드·기동·DB연결 되는지 스모크 확인. 외부 API 호출 없음.
3. **`heavy-verify`**(`workflow_dispatch` 수동 전용) — TourAPI/카카오 실호출이 필요한 무거운
   검증(`places`/`resilience`/`ratelimit`/`engine`/`queue:verify`, `course:full`/`scenarios`).
4. **`deploy-production`**(`workflow_dispatch` 수동 전용, `main` 브랜치에서만) — SSH 로 EC2 에
   코드 rsync 후 `scripts/deploy/deploy.sh <git-sha>` 실행(§7-3).

**⚠️ 임시 조치(2026-08-04)** — 원래 설계는 ②③이 main/staging push 에 자동으로 딸려오고 ④도
main push 시 자동 배포였음. 아래 두 문제 때문에 지금은 **routine push 는 ①만 돌고 항상 초록불**,
②③④는 사람이 Actions 탭에서 "Run workflow" 로 직접 실행해야 함:
- **TourAPI 무응답**: data.go.kr 개발계정 일 1,000건 한도 소진으로 실제로 응답이 아예 안 옴(로컬·
  EC2 양쪽에서 curl 20초+ 무응답 확인) — 운영계정 전환(한도 상향) 전까지 push 마다 이 API 에
  의존하면 배포가 외부 요인에 계속 막힘. **원복 조건**: 운영계정 전환 완료.
- **SSH 접속 차단**: EC2 보안그룹(`triplog-ec2-sg`)의 22번 포트가 관리자 개인 IP 하나로만 열려
  있어서(§6-3) GitHub 호스팅 러너(매번 다른 동적 IP)가 `ssh-keyscan` 단계에서부터 막힘. 보안그룹을
  `0.0.0.0/0` 로 여는 대신 수동 배포(`deploy.sh` 직접 실행)로 우회 중. **원복 조건**: 안전한
  자동배포 방식(러너의 그때그때 공인 IP 를 배포 스텝 직전에만 임시 허용했다가 끝나면 바로 회수,
  또는 AWS Systems Manager+GitHub OIDC 조합으로 SSH 자체를 안 쓰는 방식 — 정적 액세스키·
  `0.0.0.0/0` 금지) 구축.

`.github/workflows/deploy.yml` 상단 주석에 동일 내용과 정확한 되돌리기 방법(`if` 조건에 뭘
추가해야 하는지)이 적혀 있음.

### 7-2. `prisma db push` → `migrate` 전환 (③, 2026-08-03 완료)

운영 DB 는 지금까지 `db push`(마이그레이션 이력 없음)로 만들어져 왔고 **실 데이터가 있어서** 전환이
가장 위험한 작업이었음 — 아래 순서로 전부 실측 확인하며 진행(코드 변경 아니라 1회성 운영 작업, 자동화
안 함):

1. **백업 + 복원 리허설**: `backup-postgres.sh` 로 신선한 백업(S3) 뜨고, `restore-postgres.sh` 로
   격리된 임시 컨테이너에 실제 복원해서 21개 테이블·전체 데이터가 정상 복원됨을 확인(문제 생기면
   여기서 복구할 수 있는 안전망 확보 후 진행).
2. **드리프트 확인**: `prisma migrate diff --from-url <운영 DB> --to-schema-datamodel schema.prisma`
   → **빈 마이그레이션(드리프트 0)** 확인 — `db push` 가 그동안 정확히 동기화해왔다는 뜻.
3. **초기 마이그레이션 생성+검사**: `migrate diff --from-empty` 로 `prisma/migrations/
   20260803101430_init/migration.sql` 생성 → 육안으로 `CREATE SCHEMA/ENUM/TABLE/INDEX` 뿐이고
   `DROP`/`ALTER`/`DELETE` 전혀 없음을 확인 → 별도 임시 DB에 실제 적용해서 클린 적용 + 결과
   스키마가 schema.prisma 와 diff 0 임을 먼저 검증(운영 건드리기 전 dry-run).
4. **베이스라인 기록**: 운영 DB 에 `prisma migrate resolve --applied 20260803101430_init` —
   테이블을 재생성하지 않고 "이미 적용됨"만 `_prisma_migrations` 테이블에 기록
   (`applied_steps_count=0` 로 재실행이 아니라 마킹임을 확인).
5. **검증**: `migrate deploy` 실행 → **"No pending migrations to apply"** 확인 — 베이스라인 정확함.

베이스라인 전 과정에서 앱 컨테이너는 한 번도 재시작되지 않음(이미지만 새로 빌드, 기존 컨테이너는
그대로 서빙 계속) — `/health` 무중단, 데이터 행수 전부 무변경 확인. **이후 배포 파이프라인은
`migrate deploy` 만 사용**(멱등 — pending 없으면 아무것도 안 함, 자동화에 안전).

### 7-3. 배포 스크립트 + 자동 롤백 (④)

`scripts/deploy/deploy.sh <git-sha>` (EC2 에서 실행, CI 가 SSH 로 호출):

1. git SHA 로 새 이미지 빌드(`triplog-backend-app:<sha>`) — **현재 운영 컨테이너는 안 건드림**.
2. 그 새 이미지로 `prisma migrate deploy` 1회성 실행 — **실패하면 여기서 즉시 중단**(운영은 구버전
   그대로 서빙 중이라 안전, 컨테이너 교체 자체를 안 함).
3. 마이그레이션 성공 시에만 `app` 컨테이너를 새 이미지로 교체(`docker compose up -d app`).
4. `/health` 헬스체크 재시도(최대 15회, 3초 간격).
5. **통과하면**: 그 태그를 `.last_good_tag` 에 기록, 오래된 이미지 정리(현재+직전 태그만 보존).
6. **실패하면**: `.last_good_tag` 에 기록된 **직전 정상 태그로 재빌드 없이 즉시 `up -d`**(이미지가
   이미 로컬에 있어서 몇 초 안에 복구) → 다시 헬스체크로 롤백 성공까지 확인 → 그래도 워크플로
   자체는 **실패로 종료**(롤백은 됐지만 새 코드에 문제가 있었다는 걸 사람이 알아야 하므로).

레지스트리 없이 EC2 로컬 Docker 이미지 캐시만으로 롤백(단일 인스턴스라 이걸로 충분, 과설계 금지) —
git 이 서버에 없어도(rsync 전용) 태그만 바꿔서 즉시 복구 가능한 게 핵심.

**실측 검증(2026-08-03)**: 운영 EC2 위에 `docker-compose.staging.yml` 을 완전히 격리된 임시
디렉터리(`~/triplog-rollback-test`, 별도 포트 3101·별도 이미지 이름·별도 컨테이너/볼륨 — 운영
`~/triplog-backend`/컨테이너/DB 는 전혀 안 건드림)로 띄워서 `deploy.sh` 로직을 그대로 재현:
- 정상 버전(`v1-good`) 배포 → 헬스체크 통과 → 정상 태그로 기록됨.
- `/health` 가 항상 예외를 던지도록 **일부러 깨뜨린 버전**(`v2-broken`)을 배포 → 빌드·마이그레이션은
  성공, 컨테이너 교체 후 헬스체크 15회 전부 실패 → **자동으로 `v1-good` 로 롤백** → 롤백 후 헬스체크
  통과 확인(`✅ 롤백 성공`). 스크립트는 최종적으로 실패로 종료(사람이 알 수 있게).
- 검증 끝나고 임시 컨테이너·볼륨·이미지·디렉터리 전부 삭제. **운영 컨테이너(`triplog-backend-app-1`)
  는 이 테스트 도중 단 한 번도 재시작되지 않음**(uptime 연속) — `/health` 로 실측 확인.

### 7-4. 필요한 GitHub Secrets

리포 Settings → Secrets and variables → Actions 에 아래 5개 등록 필요:

| Secret | 값 | 용도 |
| --- | --- | --- |
| `EC2_SSH_PRIVATE_KEY` | `~/.ssh/triplog-key.pem` 파일 전체 내용(BEGIN/END 포함) | `deploy-production` 이 SSH 접속 |
| `EC2_HOST` | `43.201.230.238` (또는 `dam-gil.duckdns.org`) | SSH 대상 호스트 |
| `EC2_USER` | `ubuntu` | SSH 사용자 |
| `TOUR_API_KEY` | data.go.kr 서비스키(운영 `.env` 와 동일 값) | `heavy-verify`(수동 전용, §7-1)의 실 TourAPI 검증용 |
| `KAKAO_REST_KEY` | 카카오 REST 키(운영 `.env` 와 동일 값, 비어있어도 무방) | `heavy-verify`(수동 전용, §7-1)의 실 카카오 검증용 |

`POSTGRES_PASSWORD`/`JWT_SECRET`(CI 안에서만 쓰는 임시값)은 워크플로가 매 실행마다 즉석에서
만들어 쓰므로 시크릿으로 저장할 필요 없음 — 운영 `.env` 의 실제 값과는 무관.

**운영 `.env` 자체는 CI 가 절대 안 건드림** — `deploy-production` 은 코드만 rsync(`--exclude .env`)
하고 그 위에서 이미 서버에 있는 `.env` 를 그대로 읽는 방식이라, GitHub Actions 는 운영 DB
비밀번호/JWT_SECRET 을 아예 알 필요가 없음(SSH 키+호스트만 있으면 됨).

### 7-5. 인시던트 — compose project name 충돌로 운영 컨테이너 삭제(2026-08-04)

**무슨 일**: `docker-compose.staging.yml` 을 EC2 위에서 직접 수동 리허설(CI 워크플로 디버깅 목적)
하면서 `docker compose -f docker-compose.staging.yml ... down -v` 를 여러 번 실행함. 이 파일과
`docker-compose.prod.yml` 이 **같은 디렉터리**(`~/triplog-backend`)에 있고 **서비스명도 동일**
(`app`/`db`) 한데, 둘 다 project name 을 명시적으로 안 박아놔서 docker compose 가 **둘 다
디렉터리명 기준 기본값("triplog-backend")으로 잡아버림** — `container_name:` 이 서로 달라서
안전하다고 착각했지만, `down`/`down -v` 는 container_name 이 아니라 project name 으로 스코프를
잡기 때문에 staging 쪽 정리 명령이 **운영 `app`/`db`/`redis` 컨테이너까지 같이 삭제**해버림.
약 4시간 동안 운영 API 가 전부 다운(`/health` 접속 자체 불가)됐고, `/health` 를 주기적으로 보는
사람이 없어서 다음 리허설 중 우연히 발견하기 전까지 아무도 모르고 있었음.

**데이터 유실은 없었음** — `db` 서비스의 named volume 키가 운영(`pgdata`)과 스테이징
(`staging_pgdata`)으로 서로 달라서, 컨테이너는 지워져도 실제 DB 데이터(`triplog-backend_pgdata`
볼륨)는 그대로 남아있었음. 복구는 `docker compose -f docker-compose.prod.yml up -d`
(같은 프로젝트명이라 기존 볼륨을 그대로 재마운트)로 즉시 됐고, 유저/데이터 행수 실측으로 무손실
확인.

**재발방지**: 두 compose 파일 모두에 최상위 `name:` 키를 명시적으로 고정함(`docker-compose.prod.yml`
→ `triplog-backend`, 기존 암묵값과 동일하게 맞춰서 볼륨 이름이 절대 안 바뀌게 함 / `docker-compose.
staging.yml` → `triplog-staging`, 완전히 새 네임스페이스). 이제 `-f` 로 어느 파일을 지정하든
project 가 절대 안 섞여서, 스테이징을 아무리 `down -v` 해도 운영은 물리적으로 손댈 방법이 없음.
**교훈**: 같은 호스트에 여러 compose 스택을 둘 때는 `container_name:`만으로 충분하다고 가정하지
말 것 — `name:`(project) 을 반드시 명시적으로 고정해야 `down`/`down -v` 같은 프로젝트 스코프
명령이 안전하게 격리됨.

---

## 4. DB 백업

**왜 직접 관리하나**: RDS 자동백업을 안 쓰는 구성(비용 절감)이라 백업이 없으면 인스턴스 장애=데이터 전부 소실.

### 4-1. 일일 자동 백업
- `/opt/triplog/backup-postgres.sh`가 매일 **03:00 KST(=18:00 UTC)**에 cron(`/etc/cron.d/triplog-backup`)으로 실행.
- 흐름: `docker compose exec db pg_dump` → gzip → `s3://triplog-backups-205474063205/postgres/triplog-<UTC타임스탬프>.sql.gz` 업로드 → 로컬(`/var/backups/triplog/`)은 3일치만 남기고 정리.
- **S3가 진짜 보관소**다 — EC2 디스크에만 두면 인스턴스 소실 시 백업도 같이 사라짐. S3 쪽은 버킷 라이프사이클 규칙으로 14일 지나면 자동 만료(별도 정리 스크립트 불필요).
- 로그: `/var/log/triplog-backup.log`.
- 수동 1회 실행: `sudo /opt/triplog/backup-postgres.sh`

### 4-2. 복원 절차 (리허설/실복구 공용)
```bash
sudo /opt/triplog/restore-postgres.sh latest                 # S3 최신 백업
sudo /opt/triplog/restore-postgres.sh s3://<bucket>/postgres/triplog-XXXX.sql.gz
sudo /opt/triplog/restore-postgres.sh /var/backups/triplog/triplog-XXXX.sql.gz
```
- **운영 `db` 컨테이너를 건드리지 않음** — 매번 완전히 별도의 임시 `postgres:16-alpine` 컨테이너(`triplog-restore-test`)를 새로 띄워 그 안에 복원하고, 테이블별 행수 + `users` count를 확인한 뒤 임시 컨테이너를 삭제함.
- **실제 운영 DB에 복구해야 하는 상황**(재해복구)이라면: 위 스크립트로 먼저 리허설해서 덤프가 정상인지 확인 → `db` 컨테이너 볼륨을 비우고(`docker compose down -v` 또는 볼륨 교체) → `gunzip -c <dump> | docker compose exec -T db psql -U triplog -d triplog`로 직접 복원 → `docker compose up -d`.

### 4-3. 복원 리허설 결과(배포 직후, 2026-07-28)
```
[restore] 최신 백업: triplog-20260728T145135Z.sql.gz
[restore] 복원된 테이블/행수 확인
 users 1 · user_profiles 1 · user_agreements 3 (나머지 15개 테이블 0행, 신규 배포라 정상)
[restore] users 테이블 count = 1
[restore] 성공 — 덤프가 실제로 복원 가능함을 확인함.
```
배포 직후 스모크테스트로 만든 테스트 계정(`deploytest@test.com`) 1건이 백업→S3 업로드→별도 컨테이너 복원까지 정확히 살아있음을 확인. **덤프 파일이 아니라 "복원해서 실제로 열리는 데이터"까지 검증한 것.**

---

## 5. 알려진 한계 (의도적, 데모/MVP 단계)

- **단일 인스턴스 — 가용성 한계**: 인스턴스가 죽으면(하드웨어 장애·수동 재부팅 등) 서비스가 중단됨. Auto Scaling/다중 AZ 없음. 지금은 상시가동 1대로 데모·MVP 목적엔 허용하기로 한 트레이드오프.
- **RDS 자동백업 없음** — 위 §4의 수동(cron) 백업이 유일한 보호장치. 백업 스크립트/cron이 죽으면 무방비 상태가 되니 `/var/log/triplog-backup.log`를 가끔 확인할 것.
- **미디어 저장(S3)은 완료, 인코딩은 미완료** — TR-SRV-001(2026-08-04)로 운영 S3 버킷+presigned PUT/GET 은 실측 완료(§3-2). 다만 **영상 인코딩은 ffprobe-static arm64 바이너리 누락으로 전부 실패, 사진 썸네일은 ffmpeg `.screenshots()` 의 duration 요구사항 때문에 전부 실패**(로컬도 동일 — 운영만의 문제 아님) — TR-SRV-003/004 로 분리(§3-2 참고). Redis/BullMQ 는 AI-SRV-005(2026-08-03)로 이미 배포됨(§3 참고).
- ~~**`ADMIN_USER_IDS` 비어있음**~~ — **해소(2026-09-17)**: 운영 `.env` 에 `ADMIN_USER_IDS=26` 이 설정돼 있는 것을 실측 확인했다(이 문서가 "비어있음"으로 남아 있어 실제와 어긋나 있었음). 운영자 API(신고함 조회·상태변경·콘텐츠 숨김·사용자 정지)는 26번 계정으로 정상 사용 가능하다. 카카오 키(`KAKAO_REST_KEY`/`KAKAO_CLIENT_SECRET`/`KAKAO_REDIRECT_URI`)는 전부 발급·설정 완료(07_NEXT_STEPS A-3 참고).

---

## 6. 노출

- 도메인: **`dam-gil.duckdns.org`**(DuckDNS, EIP `43.201.230.238`로 수동 고정 — EIP라 IP가 안 바뀌므로 갱신 스크립트/토큰 불필요, DuckDNS 웹에서 한 번 설정하면 끝)
- 리버스 프록시: Caddy — 도메인 요청은 자동 HTTPS(Let's Encrypt), IP 직접 접속은 기존처럼 평문 HTTP 유지(둘 다 살아있음)
- HTTPS(권장): `curl https://dam-gil.duckdns.org/health`
- HTTP→HTTPS 리다이렉트: `curl http://dam-gil.duckdns.org/health` → 308 → `https://dam-gil.duckdns.org/health`
- IP 직접 접속(스모크테스트용, 그대로 유지): `curl http://43.201.230.238/health`
- API 베이스: `https://dam-gil.duckdns.org/api/v1`
- Swagger: `https://dam-gil.duckdns.org/docs`

### 6-1. Caddy 설정 (`/etc/caddy/Caddyfile`)

```caddyfile
# dam-gil.duckdns.org: 도메인 요청이라 Caddy가 자동으로 Let's Encrypt 인증서 발급/갱신
# + HTTP(80)->HTTPS(443) 자동 리다이렉트까지 처리함(추가 설정 불필요).
dam-gil.duckdns.org {
	reverse_proxy 127.0.0.1:3100
}

# 기존 IP 직접 접속(스모크테스트용) 유지 — 평문 HTTP, 위 도메인 블록과 별개로 계속 서빙.
:80 {
	reverse_proxy 127.0.0.1:3100
}
```

적용: `sudo cp <새 Caddyfile> /etc/caddy/Caddyfile && sudo systemctl reload caddy` (무중단 리로드, 재시작 아님).

### 6-2. 인증서 발급/갱신 방식

- 최초 발급 시 Caddy가 자동으로 ACME 계정을 만들고 `tls-alpn-01` 챌린지(443 포트 자체로 검증, 80 포트 불필요)로 Let's Encrypt에서 인증서를 받아옴 — 별도 스크립트/cron 없음.
- 발급 결과(2026-07-31): `issuer=Let's Encrypt CN=YE2`, `notBefore=2026-07-31`, `notAfter=2026-10-29`(90일, 표준).
- **자동 갱신**: Caddy가 백그라운드에서 만료 전(기본적으로 만료 1/3 지점 이후) 자동으로 갱신을 시도함 — 별도 cron 설정 불필요, 서버가 계속 떠있기만 하면 됨.
- 인증서 로그 확인: `sudo journalctl -u caddy | grep -i "tls.obtain\|certificate"`

### 6-3. 보안그룹

- `triplog-ec2-sg`: HTTP(80)/HTTPS(443)는 처음부터 `0.0.0.0/0` 개방 상태였음(HTTPS 붙이면서 추가로 열 것 없었음).
- SSH(22)는 관리자 IP 1개만 허용 — IP가 바뀌면 `authorize-security-group-ingress`로 새 IP 추가 후 `revoke-security-group-ingress`로 이전 IP 제거(교체, 누적 금지).
