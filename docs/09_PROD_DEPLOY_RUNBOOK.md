# 운영 배포 런북 — TR-DATA/TR-SRV 누적분 (작성일 2026-08-07)

> ⚠️ **이 문서는 아직 실행되지 않았다.** `deploy.sh`·`docker-compose.prod.yml`·`docs/08_DEPLOYMENT.md`·
> 마이그레이션 목록·`install-*-cron.sh`를 읽고 정리한 절차서다. 실제 운영 반영은 이 문서와 별개로
> 사람이 명시적으로 승인한 뒤 진행한다.
>
> **범위**: `main`(현재 `df6a018`, PR #4~#9 전부 병합됨)을 운영에 처음 반영하는 배포. 운영 EC2는
> 마지막으로 `08_DEPLOYMENT.md`가 "코드 기준 완전 일치"를 확인한 2026-08-04 시점 그대로 멈춰 있다고
> 가정(PostGIS 전환·arm64 미디어 인코딩 수정·TR-SRV-005/006/007 전부 미반영 상태). **실행 직전에
> 반드시 ①에서 실제 운영 상태를 재확인**하고 이 가정이 맞는지 검증할 것.
>
> **문서 자체의 알려진 함정 하나**: `docs/08_DEPLOYMENT.md` §3-2(121~126줄)이 "TR-SRV-003/004는
> 아직 안 고쳤다"는 문장을 그대로 갖고 있음 — 실제로는 이미 고쳐져 `main`에 병합됨(`00_STATUS.md`
> TR-SRV-003/004 항목 참고). 이 런북은 최신 상태(고쳐짐) 기준으로 작성했다 — §3-2 텍스트 자체가
> 아직 갱신 안 된 것뿐, 코드는 최신이다.

## 배포 대상 요약

| 항목 | 현재(추정, 2026-08-04 기준) | 배포 후 |
| --- | --- | --- |
| `db` 이미지 | `postgres:16-alpine`(추정 — §1 확인 필요) | `postgis/postgis:16-3.4` |
| `app` 이미지 | arm64에서 영상 인코딩·사진 썸네일 실패 상태 | 시스템 `ffmpeg` + `sharp` 정상 동작 |
| 마이그레이션 | `20260803101430_init`, `20260804230000_ai_data_001_004_region_place_master` (2개, 추정) | 위 2개 + 7개 신규(postgis, TR-DATA P1/P4/P5/P6, 갭#19, TR-SRV-007) = 총 9개 |
| S3 미디어 버킷 | 버저닝 없음 | 버저닝 + noncurrent 3일 만료 lifecycle |
| 미디어 정리 | 없음(orphan 무한 누적) | 매일 04:00 KST cron(`media-cleanup.ts`) |
| 캐시 | presigned GET에 Cache-Control 없음 | 비공개 `private,max-age=300,immutable` / 공개 `public,max-age=3600,immutable` (앱 이미지에 포함, 별도 인프라 작업 없음) |

---

## ① 사전점검

### 1-1. 운영 실제 상태 확인 (가정 검증)

```bash
ssh -i ~/.ssh/triplog-key.pem ubuntu@43.201.230.238

cd ~/triplog-backend
git log -1 --oneline 2>/dev/null || echo "(git 없음 — rsync 전용 배포라 정상. .last_good_tag로 대신 확인)"
cat .last_good_tag                      # 현재 서빙 중인 이미지 태그(=배포된 git SHA)
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml images db     # 현재 db 이미지가 정말 postgres:16-alpine인지
docker compose -f docker-compose.prod.yml exec app npx prisma migrate status   # 적용된/대기 마이그레이션 목록 — 이 출력을 신뢰의 기준으로 삼는다(위 표의 "추정"을 대체)
curl -s http://127.0.0.1:3100/health | python3 -m json.tool   # appEnv/db/redis 현재 상태
```

`migrate status` 출력이 이 런북의 "9개 중 몇 개가 pending"이라는 가정과 다르면 **④ 단계를 이 출력
기준으로 다시 계산할 것** — 특히 AI-DATA-001~004(`20260804230000`)이 이미 적용돼 있는지가 관건.

### 1-2. IAM 정책 확인 (⑤에서 막히지 않도록 미리 확인)

```bash
aws iam get-role-policy --role-name triplog-ec2-backup-role --policy-name triplog-s3-media-access
```

현재 액션이 `s3:ListBucket`/`PutObject`/`GetObject`/`DeleteObject` 뿐이면 **⑤ 전에 반드시 갱신 필요**
(아래 ⑤ 참고) — 이 확인을 지금 해두면 ⑤ 시점에 급하게 콘솔을 뒤지지 않아도 된다.

### 1-3. DB 백업 (가장 중요 — 이후 모든 단계의 안전망)

```bash
sudo /opt/triplog/backup-postgres.sh
# 출력에서 S3 업로드 경로(s3://triplog-backups-205474063205/postgres/triplog-<TS>.sql.gz) 기록해둘 것
sudo /opt/triplog/restore-postgres.sh latest
# 마지막 줄이 "[restore] 성공 — 덤프가 실제로 복원 가능함을 확인함." 인지 반드시 확인
```

`restore-postgres.sh`는 운영 DB를 전혀 안 건드리고 격리된 임시 컨테이너에서 검증만 한다(안전). **이
백업이 이후 모든 단계의 롤백 최종 수단**이다 — 아래 각 단계의 "롤백" 항목은 대부분 이 백업보다 훨씬
빠른 경로를 먼저 쓰지만, 전부 실패하면 결국 이 백업으로 복구한다.

⚠️ **주의**: `restore-postgres.sh`는 임시 컨테이너를 `postgres:16-alpine`(plain, non-PostGIS)로
띄운다. ④ 이후(=postgis extension이 실제로 CREATE된 뒤) 뜬 백업을 이 스크립트로 복원 리허설하면
`CREATE EXTENSION postgis` 구문에서 실패할 수 있음 — ④ 이후에 백업 복원을 리허설해야 한다면
스크립트의 `postgres:16-alpine` 부분을 `postgis/postgis:16-3.4`로 임시로 바꿔서 실행할 것(파일 자체는
안 고치고 그때그때 로컬 복사본으로).

### 1-4. 로컬에서 최신 `main` 확인

```bash
# 이 문서를 실행하는 사람의 로컬 머신에서
git fetch origin && git log --oneline -1 origin/main   # df6a018 이어야 함(또는 그 이후)
```

**체크리스트**:
- [ ] `migrate status` 실제 출력 확보, 이 런북의 가정과 대조 완료
- [ ] IAM 정책 현재 액션 목록 확보
- [ ] pg_dump 백업 완료 + 복원 리허설 성공 확인 + S3 백업 경로 기록
- [ ] 로컬 `main`이 배포 대상 커밋과 일치 확인

---

## ② DB 이미지 교체 (`postgres:16-alpine` → `postgis/postgis:16-3.4`)

**왜 별도 단계인가**: `deploy.sh`는 `app` 서비스만 다룬다(58~67행, `docker compose build app`/`up -d
app`) — `db` 이미지 교체는 스크립트 범위 밖이라 반드시 먼저 수동으로 끝내야 한다. `20260806160000_
tr_data_enable_postgis` 마이그레이션 자체가 "postgis 이미지로 뜬 서버에만 적용 가능, 이미지 교체가
먼저"라고 주석에 명시돼 있다(이 순서를 안 지키면 ④에서 `CREATE EXTENSION postgis`가 그냥 실패한다).

```bash
# 최신 코드(docker-compose.prod.yml에 이미 postgis 이미지가 선언돼 있음)를 먼저 반영
rsync -az -e "ssh -i ~/.ssh/triplog-key.pem" \
  --exclude node_modules --exclude .git --exclude dist --exclude .env \
  ./ ubuntu@43.201.230.238:~/triplog-backend/

ssh -i ~/.ssh/triplog-key.pem ubuntu@43.201.230.238
cd ~/triplog-backend

docker compose -f docker-compose.prod.yml pull db
docker compose -f docker-compose.prod.yml up -d db     # db 컨테이너만 재생성, pgdata 볼륨은 그대로 재사용
```

### 데이터 보존 확인 (필수 — 재생성 전/후 대조)

```bash
# 재생성 직전(1-1에서 이미 확인했다면 재사용 가능)
docker compose -f docker-compose.prod.yml exec db psql -U triplog -d triplog -tAc "SELECT count(*) FROM users;"
docker compose -f docker-compose.prod.yml exec db psql -U triplog -d triplog -tAc "SELECT count(*) FROM trips;"
docker compose -f docker-compose.prod.yml exec db psql -U triplog -d triplog -tAc "SELECT count(*) FROM media;"

# 재생성 직후 — 위와 완전히 같은 숫자가 나와야 함
docker compose -f docker-compose.prod.yml exec db psql -U triplog -d triplog -c "SELECT version();"   # postgis 이미지 기반인지 확인(PostgreSQL 16.x on ... 이미지 자체가 바뀐 건 여기선 안 보임, 아래 extension 확인이 핵심)
docker compose -f docker-compose.prod.yml exec db psql -U triplog -d triplog -tAc "SELECT count(*) FROM pg_available_extensions WHERE name='postgis';"  # 1 이어야 함(설치 가능 = 이미지가 postgis임, CREATE는 아직 안 함 — 그건 ④)
docker compose -f docker-compose.prod.yml exec db psql -U triplog -d triplog -tAc "SELECT count(*) FROM users;"
docker compose -f docker-compose.prod.yml exec db psql -U triplog -d triplog -tAc "SELECT count(*) FROM trips;"
docker compose -f docker-compose.prod.yml exec db psql -U triplog -d triplog -tAc "SELECT count(*) FROM media;"
```

세 count가 재생성 전/후 정확히 같아야 통과. `app` 컨테이너는 이 단계에서 안 건드리지만, `db`가
재시작되는 짧은 순간(수 초) 기존 연결이 끊겨 진행 중이던 요청이 실패할 수 있음 — **이 단계부터 실질적
유지보수 창(수 초~수십 초 단위 산발적 오류 가능)이 시작된다고 보고 진행**.

### 실패 시 롤백

`db` 컨테이너 재생성만으로는 `pgdata` 볼륨 내용이 지워지지 않는다(볼륨은 named volume이라 컨테이너
재생성과 독립) — 즉 이 단계 자체는 데이터 유실 위험이 낮다. 그래도 `postgis` 이미지 기동 자체가
실패하거나(예: 메모리 부족, 아키텍처 불일치) count가 다르면:

```bash
# docker-compose.prod.yml을 배포 전 상태로 되돌려서(git이 없으면 rsync로 이전 버전 파일만 다시 전송)
# db.image 를 postgres:16-alpine 으로 임시 되돌리고
docker compose -f docker-compose.prod.yml up -d db
# → 여전히 같은 pgdata 볼륨이라 postgres:16-alpine 으로도 정상 기동해야 함(postgis 확장을 아직 CREATE 안 했으므로)
```
그래도 안 되면 ①에서 만든 백업으로 **완전히 새 볼륨에** 복원(`restore-postgres.sh` 패턴을 운영
`pgdata`에 적용 — 이 경우는 사람이 직접 판단해서 진행, 자동화된 스크립트 없음. 최후의 수단).

---

## ③+④+⑦ 앱 이미지 재빌드 → 마이그레이션 → 앱 재시작 (`deploy.sh` 한 번의 호출)

**중요**: 사용자가 요청한 8단계 중 ③(이미지 재빌드)·④(migrate deploy)·⑦(앱 재시작)은 실제로는
**`deploy.sh` 하나의 실행이 원자적으로 처리**한다(빌드 → 마이그레이션 → 성공 시에만 컨테이너 교체 →
헬스체크 → 실패 시 자동 롤백). 세 단계를 따로따로 실행하지 않는다 — 아래는 그 하나의 호출과, 내부에서
실제로 벌어지는 일을 3단계로 풀어서 설명한 것.

```bash
# 로컬에서(위 ②와 동일하게 이미 rsync 했다면 생략 가능, 최신 상태 재확인 차원에서 한 번 더 권장)
rsync -az -e "ssh -i ~/.ssh/triplog-key.pem" \
  --exclude node_modules --exclude .git --exclude dist --exclude .env \
  ./ ubuntu@43.201.230.238:~/triplog-backend/

ssh -i ~/.ssh/triplog-key.pem ubuntu@43.201.230.238
cd ~/triplog-backend
sudo bash scripts/deploy/deploy.sh "$(git rev-parse HEAD)"   # 로컬 main의 실제 SHA — 임시값(manual-$(date +%s)) 대신 추적 가능한 값 권장
```

### 내부에서 벌어지는 일 (`deploy.sh` 12~79행)

1. **③ 이미지 빌드**: `DEPLOY_TAG=<sha> docker compose build app` — Dockerfile이 `apt-get install
   ffmpeg`를 포함(arm64 네이티브) + `sharp` 의존성 설치. **현재 운영 `app` 컨테이너는 안 건드림**
   (빌드만, 무중단).
2. **④ 마이그레이션**: `DEPLOY_TAG=<sha> docker compose run --rm app npx prisma migrate deploy` — 새
   이미지로 **1회성 컨테이너**를 띄워서 실행(운영 `app`은 여전히 구버전). 이 시점에 `db`가 이미 ②에서
   postgis로 바뀌어 있어야 `20260806160000_tr_data_enable_postgis`가 성공한다. 9개 마이그레이션이
   실행되며, `20260806170000`의 `ALTER TYPE "Visibility" ADD VALUE 'friends'`는 Postgres 제약상 같은
   트랜잭션에서 그 값을 못 쓰는데, `migrate deploy`가 문 단위로 적용해서 문제없음(마이그레이션 파일
   주석에 이미 설명돼 있음). **마이그레이션 실패 시 여기서 자동 중단** — 운영 컨테이너 교체 자체가
   안 일어나므로 구버전이 그대로 서빙 중, 이 시점까지는 무중단.
3. **⑦ 앱 재시작**: 마이그레이션 성공 시에만 `docker compose up -d app` — 새 이미지로 컨테이너 교체.
   이 순간이 실제 다운타임 발생 지점(수 초, 헬스체크 통과까지).
4. **헬스체크**: `/health`를 3초 간격 최대 15회(45초) 재시도.
5. **성공**: SHA를 `.last_good_tag`에 기록, 오래된 이미지 정리.
6. **실패**: `.last_good_tag`의 직전 정상 태그로 **재빌드 없이 즉시** `up -d app` → 다시 헬스체크 →
   그래도 스크립트 자체는 **실패로 종료**(사람이 인지하도록).

### 이 단계 고유 위험과 대응

- **마이그레이션은 성공했는데 헬스체크가 실패하는 경우**: `deploy.sh`가 앱 컨테이너만 이전 태그로
  롤백한다(6번) — 하지만 **DB 스키마는 이미 새 마이그레이션이 적용된 채로 남는다**(마이그레이션에
  자동 롤백 없음, `deploy.sh`도 DB를 되돌리지 않음). 구버전 앱 코드가 새 스키마(예: `Media.orphanedAt`
  같은 추가 컬럼)를 만나는 건 전부 additive라 무해하지만, **혹시 이후 조사가 필요하면 "앱은 구버전,
  DB는 신버전 스키마"인 상태임을 인지하고 시작할 것**.
- **`deploy.sh` 자체가 중간에 죽는 경우**(SSH 끊김 등): `.last_good_tag`는 5번 단계에서만 갱신되므로,
  스크립트가 죽어도 그 파일은 이전 정상 태그를 계속 가리킨다 — 아래 "완전 수동 롤백"으로 복구.
- **⚠️ `latest` 태그 함정**(`08_DEPLOYMENT.md` 57~67행 그대로): 이후 `.env`만 바꾸고 앱만 재기동하고
  싶을 때 `DEPLOY_TAG` 없이 `docker compose up -d app`을 실행하면 `latest`로 조용히 폴백돼서 옛날
  이미지로 떨어진다. 항상 `.last_good_tag` 값을 명시할 것.

### 완전 수동 롤백 (deploy.sh 롤백 기능 자체가 안 먹힐 때)

```bash
GOOD_TAG=$(cat ~/triplog-backend/.last_good_tag)   # ①에서 미리 기록해둔 배포 전 값
cd ~/triplog-backend
sudo DEPLOY_TAG=$GOOD_TAG docker compose -f docker-compose.prod.yml up -d app
curl -sf http://127.0.0.1:3100/health
```
DB 스키마까지 되돌려야 하는 최악의 경우(신규 마이그레이션이 구버전 앱과 호환 안 되는 게 뒤늦게
발견됐다면 — 이번 배포분은 전부 additive라 이론상 발생 안 해야 하지만): ①의 pg_dump 백업으로 복원.
운영 DB를 대상으로 하는 실복구라 `restore-postgres.sh`를 그대로 쓰지 않고 신중하게 별도 판단 필요
(다운타임 확대 감수, 사람이 직접 진행).

**체크리스트**:
- [ ] `deploy.sh` 실행 전 `.last_good_tag` 현재값 별도 기록
- [ ] `migrate deploy` 로그에서 9개(또는 ①에서 확인한 실제 pending 개수) 전부 적용 확인
- [ ] 헬스체크 통과 확인
- [ ] `.last_good_tag`가 새 SHA로 갱신됐는지 확인

---

## ⑤ S3 버킷 버저닝 + noncurrent 3일 lifecycle

### ⚠️ 먼저: IAM 정책 갱신 (버저닝 활성화보다 먼저 — 순서 중요)

**이번 조사에서 새로 발견한 위험**: `AccountService`(계정삭제 purge)가 TR-SRV-007에서
`S3Service.deletePrefixAllVersions()`로 바뀌었다 — 이 메서드는 `ListObjectVersionsCommand`/버전
지정 `DeleteObjectsCommand`를 쓰는데, 현재 `triplog-s3-media-access` 인라인 정책은 `s3:ListBucket`/
`PutObject`/`GetObject`/`DeleteObject`만 허용한다. **버전 관련 액션(`s3:ListBucketVersions`/
`s3:GetObjectVersion`/`s3:DeleteObjectVersion`)이 없으면, 버저닝을 켜는 순간부터 계정삭제 시 S3
퍼지가 `AccessDenied`로 조용히 실패**한다(`AccountService`가 try/catch로 감싸서 로그만 남기고 DB
퍼지는 계속 진행하므로 API는 200을 반환함 — 즉 **탈퇴 처리는 "성공"하는데 실제로는 미디어가 S3에
그대로 남는 프라이버시 회귀**가 생긴다. 반드시 버저닝 활성화 전에 먼저 고칠 것.

```bash
# 현재 정책 백업
aws iam get-role-policy --role-name triplog-ec2-backup-role --policy-name triplog-s3-media-access \
  --query 'PolicyDocument' > /tmp/triplog-s3-media-access.before.json

# 새 정책(기존 액션 + 버전 관련 3개 추가) — 버킷 ARN은 08_DEPLOYMENT.md §1의 값으로
cat > /tmp/triplog-s3-media-access.json <<'EOF'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:ListBucketVersions"],
      "Resource": "arn:aws:s3:::triplog-media-205474063205"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:GetObjectVersion", "s3:DeleteObject", "s3:DeleteObjectVersion"],
      "Resource": "arn:aws:s3:::triplog-media-205474063205/*"
    }
  ]
}
EOF
aws iam put-role-policy --role-name triplog-ec2-backup-role --policy-name triplog-s3-media-access \
  --policy-document file:///tmp/triplog-s3-media-access.json
```

**검증**(운영 EC2에서, 실제 인스턴스 역할로): 테스트용 계정을 하나 만들어 미디어 업로드 →
버저닝 켠 뒤 → 계정삭제 → `s3Objects` 카운트가 0이 아니고 실제로 `mc ls --versions`(또는
`aws s3api list-object-versions`)로 해당 prefix에 아무 버전도 안 남는지 확인. 이 검증은 ⑧
스모크 테스트에 포함(아래 참고).

### 버저닝 + lifecycle 활성화

```bash
aws s3api put-bucket-versioning \
  --bucket triplog-media-205474063205 \
  --versioning-configuration Status=Enabled

cat > /tmp/media-lifecycle.json <<'EOF'
{
  "Rules": [
    {
      "ID": "tr-srv-007-noncurrent-3day-expiry",
      "Status": "Enabled",
      "Filter": {},
      "NoncurrentVersionExpiration": { "NoncurrentDays": 3 }
    }
  ]
}
EOF
aws s3api put-bucket-lifecycle-configuration \
  --bucket triplog-media-205474063205 \
  --lifecycle-configuration file:///tmp/media-lifecycle.json

# 확인
aws s3api get-bucket-versioning --bucket triplog-media-205474063205
aws s3api get-bucket-lifecycle-configuration --bucket triplog-media-205474063205
```

### 롤백

버저닝은 "Suspended"로는 되돌릴 수 있어도 **완전히 끌 수는 없음**(AWS S3 제약 — 이미 버전이 생긴
객체들은 그대로 남음). 문제가 생기면:
```bash
aws s3api put-bucket-versioning --bucket triplog-media-205474063205 --versioning-configuration Status=Suspended
```
IAM 정책은 백업해둔 이전 버전으로 즉시 복원 가능:
```bash
aws iam put-role-policy --role-name triplog-ec2-backup-role --policy-name triplog-s3-media-access \
  --policy-document file:///tmp/triplog-s3-media-access.before.json
```
애플리케이션 코드(`deletePrefixAllVersions`/`presignGet` 캐시 헤더)는 버저닝 유무와 무관하게
안전하게 동작하도록 짜여 있어(TR-SRV-007/005 PR 검증 내용 참고) 버저닝을 못 켜도 앱 자체가 깨지진
않는다 — 이 단계는 배포 전체를 막는 게이트가 아니라 독립적으로 재시도 가능.

**체크리스트**:
- [ ] IAM 정책 갱신 완료 + 백업 파일 보관
- [ ] 버저닝 Enabled 확인
- [ ] lifecycle 규칙 등록 확인
- [ ] (⑧에서) 계정삭제 시 버전까지 완전삭제되는지 실측 확인

---

## ⑥ media-cleanup cron 설치

```bash
ssh -i ~/.ssh/triplog-key.pem ubuntu@43.201.230.238
cd ~/triplog-backend
sudo ./scripts/deploy/install-media-cleanup-cron.sh
cat /etc/cron.d/triplog-media-cleanup
```

매일 04:00 KST(19:00 UTC, `backup-postgres.sh`의 03:00 KST 다음 시간대) 실행되도록 등록. **바로
정리가 도는 게 아니라 다음 스케줄까지 대기** — 즉시 동작을 확인하고 싶으면 수동 1회 실행:
```bash
cd ~/triplog-backend && docker compose -f docker-compose.prod.yml exec -T app npm run media:cleanup
```

### 롤백

```bash
sudo rm -f /etc/cron.d/triplog-media-cleanup
```
cron 파일 삭제만으로 완전히 원복(정리 스크립트가 뭔가를 이미 지웠다면 그건 별개 — 스크립트 자체는
유예기간·재확인 로직이 있어 안전하게 설계돼 있음, TR-SRV-007 PR 참고).

**체크리스트**:
- [ ] `/etc/cron.d/triplog-media-cleanup` 파일 존재 확인
- [ ] 수동 1회 실행으로 정상 동작(에러 없이 `[media-cleanup] done` 로그) 확인

---

## ⑧ 스모크 테스트

전부 `https://dam-gil.duckdns.org` 또는 `http://127.0.0.1:3100`(EC2 내부) 기준.

### 8-1. 기본 헬스

```bash
curl -s https://dam-gil.duckdns.org/health | python3 -m json.tool
# status:ok, checks.db:up, checks.redis:up 확인
```

### 8-2. 인증

```bash
# 기존 검증 계정 또는 신규 가입으로 로그인 → JWT 발급 확인
curl -s -X POST https://dam-gil.duckdns.org/api/v1/auth/login \
  -H "Content-Type: application/json" -d '{"email":"...","password":"..."}'
# access/refresh 토큰 정상 발급 확인, /users/me 로 조회까지
```

### 8-3. TR(여행기록) 엔드포인트

```bash
TOKEN=<위에서 받은 access>
# 다이어리 생성 → 확인 → 정리
curl -s -X POST https://dam-gil.duckdns.org/api/v1/trips -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"title":"smoke-test","visibility":"private"}'
# 응답에 status:recording, isDeleted:false 등 P1 신규 필드 정상 반영 확인(마이그레이션 실효 증거)
```
PostGIS 경로(`PlaceCacheService.findNearbyForRecordMatch`)는 `addItem()`에 `lat`/`lng`를 넣어 기록
추가해보고, `hasPostgis()`가 실제로 `true`가 되는지는 로그(`[Nest] ... PostGIS` 관련 debug 로그가
있다면) 또는 응답의 `matchedPlace`가 채워지는지로 간접 확인(직접 로그 레벨을 debug로 잠깐 올리는 게
더 확실 — production 로그 레벨은 error/warn/log뿐이라 필요시 일시적으로만 조정 고려).

### 8-4. 미디어 업로드/인코딩 (arm64 ffmpeg 수정 실효 확인 — 이번 배포의 핵심 검증 포인트)

```bash
# 1) presigned 업로드 URL 발급
curl -s -X POST https://dam-gil.duckdns.org/api/v1/media/upload-url -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"mime":"video/mp4","bytes":<실제바이트수>}'
# 2) 반환된 uploadUrl로 실제 영상 파일 PUT(3~8초 분량 짧은 mp4 준비)
curl -X PUT "<uploadUrl>" -H "Content-Type: video/mp4" --data-binary @smoke-test.mp4
# 3) complete 호출
curl -s -X POST https://dam-gil.duckdns.org/api/v1/media/<id>/complete -H "Authorization: Bearer $TOKEN"
# 4) 잠시 대기 후 상태 확인 — status:ready, durationSec 채워짐, thumbUrl 존재까지 확인해야
#    "진짜 arm64에서 ffmpeg가 도는지"가 증명됨(기존엔 여기서 무조건 failed 였음)
sleep 5
curl -s https://dam-gil.duckdns.org/api/v1/media/<id> -H "Authorization: Bearer $TOKEN" | python3 -m json.tool
```
사진도 동일 흐름으로 1건 확인(`status:ready` + `thumbUrl`/`detailUrl`/`listUrl` 전부 채워지는지 —
TR-SRV-003 다중 사이즈 실효 확인).

**Cache-Control 확인**(TR-SRV-005): 위에서 받은 `url`을 실제로 `curl -sD -`로 fetch해서 응답 헤더의
`Cache-Control: private, max-age=300, immutable` 확인(비공개). 공개 다이어리로 전환 후
`GET /public/trips/:id`의 `mediaUrl`도 같은 방식으로 fetch해서 `public, max-age=3600, immutable`
확인.

### 8-5. 계정삭제 → S3 완전삭제 (⑤ IAM 갱신 실효 확인 — 반드시 확인)

```bash
# 위 스모크 테스트 계정으로
curl -s -X DELETE https://dam-gil.duckdns.org/api/v1/account -H "Authorization: Bearer $TOKEN"
# 응답의 purged.s3Objects 가 업로드한 객체+버전 수만큼 나오는지 확인(0이면 ⑤의 IAM 갱신이
# 안 먹힌 것 — 위 8-4에서 올린 파일이 그대로 S3에 남아있는지 aws s3api list-object-versions 로 직접 대조)
aws s3api list-object-versions --bucket triplog-media-205474063205 \
  --prefix "media/<smoke-test-userId>/" --query 'Versions[].Key'
# 빈 배열이어야 함
```

**체크리스트**:
- [ ] `/health` 정상
- [ ] 로그인/JWT 정상
- [ ] 다이어리 생성 + P1 신규 필드 반영 확인
- [ ] 영상 업로드 → 인코딩 → `status:ready`(핵심 — arm64 수정 실효 증거)
- [ ] 사진 업로드 → 3사이즈 생성 확인
- [ ] presigned URL Cache-Control 헤더(비공개/공개 둘 다) 확인
- [ ] 계정삭제 → S3 완전삭제(버전까지) 확인
- [ ] 스모크 테스트로 만든 데이터 전부 정리됐는지 최종 확인(계정삭제로 대부분 자동 정리됨)

---

## 전체 순서 요약

```
① 사전점검(현재 상태 확인 + IAM 정책 확인 + pg_dump 백업 + 복원 리허설)
   ↓
② db 이미지 교체(postgres→postgis, 볼륨 보존 확인)
   ↓
③+④+⑦ deploy.sh 실행(이미지 빌드 → migrate deploy → app 교체 → 헬스체크, 실패 시 자동 롤백)
   ↓
⑤ S3 버저닝+lifecycle (IAM 정책 갱신이 먼저 — 순서 중요)
   ↓
⑥ media-cleanup cron 설치
   ↓
⑧ 스모크 테스트(auth·TR·미디어 업로드/인코딩·Cache-Control·계정삭제 S3 완전삭제)
```

⑤·⑥은 ③+④+⑦(앱 배포)과 서로 하드 의존성이 없어 순서를 바꿔도 되지만, ⑤ 내부의 "IAM 정책 먼저,
버저닝은 그다음"은 반드시 지킬 것 — 이 순서를 어기면 계정삭제 시 S3 퍼지가 조용히 실패하는 구간이
생긴다.
