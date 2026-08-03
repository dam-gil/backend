# Triplog 백엔드 배포 (AWS EC2 단일 인스턴스)

> 기준일: 2026-08-03(AI-SRV-001 환경 분리 반영) · 대상: `triplog/backend/` 배포 전반
> 방식: **AWS EC2 1대에 앱+PostgreSQL+Redis 를 Docker Compose로.** 관리형 RDS/ElastiCache 안 씀(최소요금).
> 미디어(S3)는 여전히 이번 배포 범위 아님 — 영상 기능 붙일 때 추가.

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
| IAM | `triplog-ec2-backup-role` → 인스턴스 프로파일 `triplog-ec2-backup-profile`(EC2에 연결됨). 정책은 이 버킷 하나에만 `s3:ListBucket`/`PutObject`/`GetObject`/`DeleteObject` — 정적 액세스키 없음 |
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
   ├─ backup-postgres.sh       # 일일 백업(cron)
   ├─ install-backup-cron.sh   # 백업 스크립트+cron 설치
   └─ restore-postgres.sh      # 복원 리허설/실복구
```

- `db` 컨테이너는 named volume(`triplog-backend_pgdata`)로 영속화, 외부 미노출(호스트 포트 매핑 없음).
- `app` 컨테이너는 `127.0.0.1:3100`에만 바인딩 — 외부에서 3100 직접 접근 불가, Caddy가 80/443에서 리버스 프록시.
- 코드는 GitHub 리포가 비공개라 `rsync`로 로컬→서버 전달(CI 없음). 재배포 시:
  ```bash
  rsync -az -e "ssh -i ~/.ssh/triplog-key.pem" \
    --exclude node_modules --exclude .git --exclude dist --exclude .env \
    ./ ubuntu@43.201.230.238:~/triplog-backend/
  ssh -i ~/.ssh/triplog-key.pem ubuntu@43.201.230.238 \
    'cd ~/triplog-backend && sudo docker compose -f docker-compose.prod.yml up -d --build'
  ```
- 스키마 변경 시: `sudo docker compose -f docker-compose.prod.yml exec app npx prisma db push` (마이그레이션 파일이 생기면 `migrate deploy`로 전환).

---

## 3. 시크릿

서버 `~/triplog-backend/.env`에만 존재(git 커밋 금지, `.gitignore` 처리됨). `.env.example` 대비 이번 배포에서 실제로 채운 값:

| 변수 | 값 | 비고 |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | 랜덤 32byte hex | `openssl rand -hex 24`로 서버에서 직접 생성, 로컬로 전송 안 함 |
| `DATABASE_URL` | `postgresql://triplog:<위 값>@db:5432/triplog` | 컴포즈 내부 네트워크의 `db` 호스트명 사용 |
| `JWT_SECRET` | 랜덤 96byte hex | 로컬 dev의 `change-me-in-prod` 아님, 서버 전용 신규 생성 |
| `TOUR_API_KEY` | 로컬 dev와 동일 실키 | data.go.kr 서비스키 |
| `KAKAO_REST_KEY` | (비어있음) | **발급 대기 — 입력되면 카카오 Local/로그인 연동 착수 가능** |
| `ADMIN_USER_IDS` | (비어있음) | 운영자 지정 필요해지면 채움(신고 상태변경 권한) |

S3 관련 env는 **의도적으로 아예 안 넣음** — `s3.service.ts`(빈 자격증명으로도 생성자가 안 죽음)가 이미 graceful하게 없는 상태를 견디도록 짜여 있어서, 그냥 없어도 앱이 정상 기동함. 미디어 업로드(`POST /media/*`)만 실제 호출하면 실패함 — 이번 배포 범위 밖이라 의도된 상태. Redis 는 AI-SRV-005(2026-08-03)로 배포 완료(`docker-compose.prod.yml` 의 `redis` 서비스) — `/health` 의 `redis: up`.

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
분리돼 있어 충돌하지 않는다. **AI-SRV-017(CI/CD 배포 단계 분리)에서 이 프로파일을 "배포 파이프라인이
먼저 올리고 검증한 뒤 production 으로 승격"하는 타깃으로 그대로 재사용할 계획.**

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
- **Redis/S3/BullMQ 없음** — 캐시·쿼터가드 비활성(TourAPI 매 요청 직접 호출, graceful degrade라 에러는 안 남), 미디어 업로드 기능은 호출 시 에러.
- **`KAKAO_REST_KEY`, `ADMIN_USER_IDS` 비어있음** — 카카오 키 입력 전까지 로그인/Local 연동 불가, 운영자 지정 전까지 신고 상태변경 API 사용 불가(기능 자체는 정상 배포됨).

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
