# 신규 환경 프로비저닝 런북

> **왜 이 문서가 있나**: 참조 데이터 적재가 `scripts/deploy/deploy.sh` 에 **들어 있지 않다**.
> deploy.sh 는 빌드 → `prisma migrate deploy` → 컨테이너 교체까지만 한다. 그래서 스키마는 최신인데
> 참조 테이블이 비어 엔드포인트가 조용히 빈 응답을 내는 일이 실제로 일어났다
> (2026-09-04 운영 실측: `regions` 0행 → `/search/region-filters` 가 `{"items":[]}`).
> 새 환경을 띄우거나 DB 를 새로 만들 때는 **아래 순서를 사람이 직접** 밟아야 한다.

## 순서

### 1. 마이그레이션 — deploy.sh 가 자동으로 함 ✅
```bash
# scripts/deploy/deploy.sh 안에서 실행됨. 따로 할 필요 없음.
npx prisma migrate deploy
```
새 이미지로 **1회성 컨테이너**에서 먼저 돌리고, 성공해야 운영 컨테이너를 교체한다.
실패하면 구버전이 그대로 서빙되므로 안전하다.

### 2. `npm run regions:seed` → `tour_regions`, `tour_region_aliases`
TourAPI areaCode 체계(시·도 17 + 시·군·구)를 담는 **TourAPI 호환 테이블**.

⚠️ **이름이 비슷한 3단계와 헷갈리지 말 것** — 아래 표 참고.
⚠️ `assertNotProduction` 가드가 있다(§가드 참고).

### 3. `npm run region:preprocess` → `regions`, `region_external_mappings`, `region_adjacencies`, `region_aliases`
서비스가 실제로 쓰는 **canonical Region 트리**. `/search/region-filters`·`/search/regions` 의 소스다.

```bash
npm run region:preprocess              # 기본 — TourAPI areaCode2 약 18콜
npm run region:preprocess -- --withKakao   # ⚠️ 시군구마다 카카오 역지오코딩(250콜+). 필요할 때만
```
- 전부 `upsert` 라 **멱등**(재실행 안전).
- 가드 **없음** — 운영에서 바로 실행 가능하다.

#### `regions:seed` vs `region:preprocess` — 반드시 구분할 것

| | 채우는 테이블 | 소비처 |
|---|---|---|
| `regions:seed` | `tour_regions`, `tour_region_aliases` | TourAPI 코드 매핑 |
| **`region:preprocess`** | **`regions`**, `region_external_mappings`, `region_adjacencies`, `region_aliases` | **`/search/region-filters`, `/search/regions`** |

이름이 비슷해서 "regions 시드는 돌렸다"고 착각하기 쉽다. `/search/*` 가 비면 **3단계**를 의심할 것.

### 4. 서비스 문서(약관·개인정보) — **시드하지 말 것** ❌
`scripts/seed-service-documents.ts`(`npm run documents:seed`)가 있지만 **운영에 쓰면 안 된다.**

- `ServiceDocument` 는 **본문이 아니라 URL 만** 저장한다(`documentType`, `version`, `url`, `effectiveAt`, `isActive`).
- 시드에 박힌 URL 이 `https://damgil.example.com/docs/...` 인데 `example.com` 은 RFC 2606 **문서 전용 예약 도메인**이라 실제로 존재할 수 없다.
- 이걸 넣으면 약관 링크가 **"활성 문서(200)"인데 죽은 URL** 이 된다. 지금의 404(`DOCUMENT_NOT_FOUND`)보다 나쁘다 —
  문제가 드러나지 않고 가짜 약관이 라이브가 되기 때문이다.
- 게다가 시드는 `isActive=true` 가 이미 있으면 **건너뛰기만** 해서, 나중에 실문안이 생겨도 더미가 자리를 차지한 채 남는다.

**올바른 절차**: ① 법무·기획에서 실제 약관/개인정보처리방침 문안 확보 → ② 어딘가에 호스팅(정적 페이지·S3 등)
→ ③ 관리자 API `POST /settings/documents`(AdminGuard)로 등록. **시드도 `--force-production` 도 이 건엔 불필요하다.**

### 5. (선택) 축제 DB 적재 — 기획 확인 후
`scripts/preprocess-festivals.ts`. **npm 명령이 없고** `assertNotProduction` 가드가 있다.

- `GET /festivals` 는 **TourAPI 라이브**라 DB 없이도 정상 동작한다(운영 실측 279건).
- DB 가 필요한 건 `GET /festivals/db` 와 `GET /search/festivals`(통합검색) 뿐이다.
- 시군구 232개를 순회하므로 TourAPI 232콜+ , 축제 건수만큼 카카오 역지오코딩이 더해진다.
- ⚠️ **날짜성 데이터인데 갱신 스케줄이 없다.** 한 번 적재해도 종료된 축제가 남고 신규가 안 들어온다.
  적재하려면 **갱신 배치 설계가 함께** 필요하다(현재 크론은 `media-cleanup` 하나뿐).

→ "통합검색에 축제를 포함할 것인가"가 정해지기 전에는 적재하지 않는다.

## 가드(`assertNotProduction`)에 대해

`scripts/lib/guard-not-production.ts` 는 `APP_ENV=production` 이면 스크립트를 즉시 종료시킨다.
테스트·시드 데이터가 운영 DB 로 들어가는 걸 막는 안전장치이므로 **제거하지 않는다.**
실데이터 적재용 스크립트를 운영에서 돌려야 한다면 가드를 없애는 대신
**`--force-production` 같은 명시 플래그**를 추가해 "의도적으로만 뚫리게" 한다.

가드 현황:

| 스크립트 | npm 명령 | 가드 |
|---|---|---|
| `preprocess-regions.ts` | `region:preprocess` | 없음 |
| `seed-regions.ts` | `regions:seed` | 있음 |
| `seed-service-documents.ts` | `documents:seed` | 있음 (§4 — 애초에 쓰면 안 됨) |
| `preprocess-festivals.ts` | **없음** | 있음 |
| `preprocess-places.ts` | `place:preprocess` | 있음 |

## rsync 배포 시 주의 — `.last_good_tag` 를 지우지 말 것

서버(`/home/ubuntu/triplog-backend`)는 git 저장소가 아니라 **rsync 로 코드를 받는다.**
`deploy.sh` 는 마지막 정상 배포 태그를 `.last_good_tag` 파일에 기록해뒀다가, 헬스체크 실패 시
**재빌드 없이** 그 태그 이미지로 즉시 롤백한다. 이 파일은 레포에 없으므로 `--delete` 가 지워버린다.

```bash
rsync -az --delete \
  --exclude '.git' --exclude 'node_modules' --exclude 'dist' \
  --exclude '.env' --exclude '.last_good_tag' \   # ← 필수
  --exclude 'data' --exclude 'backups' --exclude '*.log' \
  -e "ssh -i ~/.ssh/triplog-key.pem" \
  ./ ubuntu@<host>:/home/ubuntu/triplog-backend/
```

⚠️ 실제로 이걸 빠뜨려 사고가 났다(2026-09-02). 파일이 지워진 채 배포가 시작돼
①그 회차의 자동 롤백이 비활성이었고 ②정리 단계가 직전 정상 이미지를 삭제해버렸다.
배포 자체는 성공했지만, 실패했다면 재빌드 없이는 되돌릴 수 없는 상태였다.

## 백업 스크립트 — 레포본과 서버본이 다르다

- 레포 `scripts/deploy/backup-postgres.sh` 는 **템플릿**이다. S3 버킷이 `__S3_BUCKET__` 플레이스홀더라
  그대로 실행하면 덤프는 되지만 **S3 업로드가 실패**한다.
- 실제 동작본은 서버 **`/opt/triplog/backup-postgres.sh`** 이고, `/etc/cron.d/triplog-backup` 이
  매일 18:00 에 root 권한으로 돌린다(`ubuntu` crontab 이 아니다 — 여기서 헷갈리기 쉽다).
- 수동 백업은 `sudo /opt/triplog/backup-postgres.sh` 로 할 것.
