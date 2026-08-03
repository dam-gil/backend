# Triplog — 내 다음 작업 + Swagger 사용법

> 기준일: 2026-07-29(B1~B9) · 대상: 담당자(개발/기획) 본인용
> 현재: 백엔드 **B1~B9 완료**(B8은 블랭크 유저 반영까지·B9는 5케이스 실측검증+`POST /courses` API 노출+카카오 카페·맛집 레인까지 완료) + **AWS EC2 배포 완료**(2026-07-28, [08_DEPLOYMENT.md](./08_DEPLOYMENT.md)) + **카카오 Local·로그인 연동 완료**(2026-07-29) + **HTTPS·로깅/관측·계정삭제 purge 완전화 완료**(2026-07-31, COM-SRV-001~005). GitHub `dam-gil/backend`, 공용 Swagger `https://dam-gil.duckdns.org/docs`(직접 IP `http://43.201.230.238/docs`도 병행).
> **완료/미완료 현황의 단일 진실 소스는 [00_STATUS.md](./00_STATUS.md)**. 구현 이력은 [05_BUILD_PROGRESS](./05_BUILD_PROGRESS.md).

---

## A. 내가 직접 해야 할 일 (사람 손 필요)

코드 말고 **내(사람)가 결정·신청·입력**해야 진행되는 것들.

### A-1. 지금 바로 (5분)
- [x] **카카오 REST 키 입력** — ✅ 완료(2026-07-29). 카카오 콘솔에서 OPEN_MAP_AND_LOCAL(카카오맵/로컬)·카카오 로그인 두 제품도 활성화 확인 → 카카오 Local 연동·`POST /auth/kakao`(에러 경로) 구현·검증 완료.
- [ ] **`.env` 운영값 점검** — `JWT_SECRET` 이 아직 `change-me-in-prod` 이면 배포 전 랜덤 값으로 교체. (`TOUR_API_KEY`·`KAKAO_REST_KEY` 는 이미 설정됨)

### A-2. 신청해두기 (승인 대기 있음 → 미리 눌러두면 좋음)
- [ ] **data.go.kr 운영계정 전환** — 현재 개발계정 **일 1,000건** 제한. 마이페이지에서 한도 상향 신청.
      (MVP 개발엔 충분하지만 데모·다사용자 테스트 전 상향 권장)
- [ ] (선택) **관광 데이터 추가 신청** — 혼잡도(15128555)·지역별 방문자수(15101972)·연관 관광지(15128560).
      승인 나면 혼잡/추천 강화에 사용. 미승인이어도 핵심 기능엔 지장 없음.

### A-3. 결정이 필요한 것 (내가 방향 정해야 함)
- [x] **배포 방식** — ✅ 완료(2026-07-28): AWS EC2 단일 인스턴스(Docker Compose, 앱+PostgreSQL) 배포. 공용 URL `http://43.201.230.238`, 상세는 [08_DEPLOYMENT.md](./08_DEPLOYMENT.md).
- [ ] **카카오 로그인 실토큰 e2e — 🚦 출시 전 필수 검증 게이트(2026-08-04 구현 완료, 실브라우저 검증 대기)**: 프론트 없이도 끝까지 검증할 수 있게 서버 OAuth(authorization code) 흐름 추가 — `GET /auth/kakao/login` → 카카오 로그인·동의 → `GET /auth/kakao/callback` 이 code 를 토큰으로 교환해 JWT 발급(기존 `POST /auth/kakao` 토큰 방식과 find-or-create 로직 공유, 상세는 [08_DEPLOYMENT.md §3-1](./08_DEPLOYMENT.md)). **남은 건 사용자의 카카오 콘솔 설정 + 실제 브라우저 로그인 1회뿐**:
  1. developers.kakao.com → 내 애플리케이션 → 기존 앱 선택 → "카카오 로그인" 활성화 확인.
  2. 같은 화면 "Redirect URI 등록" → `https://dam-gil.duckdns.org/api/v1/auth/kakao/callback` 추가.
  3. "카카오 로그인 > 보안" → Client Secret 코드 생성 → 값을 알려주면 서버 `.env`(`KAKAO_CLIENT_SECRET`)에 반영(git 미포함, "사용함" 활성화 여부는 아무거나 무방 — 코드가 둘 다 처리).
  4. "동의항목"에서 닉네임(profile_nickname) 항목이 켜져 있는지 확인.
  5. 위 설정 후 `https://dam-gil.duckdns.org/api/v1/auth/kakao/login?terms=true&privacy=true&age14=true` 를 브라우저로 직접 방문 → 카카오 로그인·동의 → JWT 확인, 그걸로 Swagger Authorize→`/users/me` 확인, 같은 URL 재방문(파라미터 없이)으로 재로그인 매칭 확인, 로그아웃/계정삭제까지 정상인지 확인. **이 항목을 건너뛰고 출시하지 말 것.**
- [ ] **프론트엔드** — 별도 담당/프레임워크. 백엔드 API 계약은 Swagger `/docs` 로 그대로 넘기면 됨.

---

## B. Claude(나)에게 시키면 되는 남은 개발

내가 A를 처리하면, 아래는 요청만 하면 구현·검증해줌. (우선순위 순)

| 작업 | 선행조건 | 효과 |
| --- | --- | --- |
| **미디어 BullMQ 큐잉** | Redis 기동 | 인코딩 durability(운영 전 필수) |
| **`place_cache` 미러 적재** | — | 추천 축 영속화·TourAPI 쿼터 절감 |
| **`pop`(인기) 축 SavedPlace 연동** | 찜 데이터 축적 | 지금은 찜 데이터가 거의 없어 효과 0(의도적 보류) |
| **CI 파이프라인** | — | 배포는 완료(수동 rsync) — 자동배포만 남음 |
| (후순위) 친구공개 · 실시간 공동편집 · LLM 추천이유 | — | 확장 기능 |

> ✅ 완료: 카카오 Local 연동(카페·맛집 개인화 레인, 앵커 밀도 보강 포함) + `POST /auth/kakao`(2026-07-29) — 상세는 [05_BUILD_PROGRESS §2 카카오 연동 구현 노트](./05_BUILD_PROGRESS.md).
> 예: "BullMQ로 미디어 큐잉 전환해줘" 처럼 말하면 됨.

---

## C. Swagger 사용법 (API 직접 눌러보기 / 회의 시연)

Swagger UI = **API 문서 + 실행 콘솔**. 코드 몰라도 브라우저에서 클릭으로 모든 API를 호출할 수 있다.

### C-1. 서버 켜기 (안 떠 있으면)
```bash
cd triplog/backend
node scripts/dev-db.mjs &   # :5432 DB
node scripts/dev-s3.mjs &   # :9000 S3(미디어용)
npm run start:dev           # :3100
```
→ 브라우저에서 **`http://localhost:3100/docs`** 접속. (안 열리면 서버가 꺼진 것)

### C-2. 로그인해서 인증 API까지 열기 (핵심 3단계)
API 옆 **자물쇠 🔒** 아이콘 = 로그인 필요. 아래로 열 수 있다.

1. **`auth` → `POST /auth/signup`** → `Try it out` → 본문 채우고 → `Execute`
   ```json
   { "email": "me@test.com", "password": "pass1234", "nickname": "테스터",
     "agreements": { "terms": true, "privacy": true, "age14": true } }
   ```
2. **`POST /auth/login`** 실행 → 응답의 **`access` 값(긴 토큰) 복사**
3. 화면 **우측 상단 `Authorize` 🔓 버튼** 클릭 → 복사한 토큰 붙여넣기(‘Bearer’ 안 붙여도 됨) → `Authorize` → `Close`
   → 이제 자물쇠 잠긴 API도 전부 실행 가능. (새로고침해도 유지됨)

### C-3. 회의 시연 골든 패스 (순서대로 Execute)
1. `trips` → **`POST /trips`** `{ "title":"경주 1박2일", "visibility":"public" }` → 응답 `id` 기억
2. `trips` → **`POST /trips/{id}/items`** `{ "kind":"photo", "capturedAt":"2026-07-16T10:00:00Z", "lat":35.8347, "lng":129.2194, "note":"첨성대" }`
   → 응답의 `matchedPlace` 에 **자동 매칭된 관광지**가 보임(위치 태깅 시연 포인트)
3. `feed` → **`GET /feed/public`** → 방금 공개 여행이 피드에 노출
4. `recommend` → **`GET /recommend`** `area=35` → **이유가 붙은 추천 카드** N개(핵심 데모)
5. `recommend` → **`GET /recommend/now`** `lat=35.8347 lng=129.2194` → 주변+시간대+근처 축제
6. `courses` → **`POST /courses`** `{ "area":35, "mustInclude":["첨성대"], "mood":["조용한"] }` → 볼거리 사이에 **카카오 카페·맛집**(lane=cafe/food)이 무드 매칭 이유("선호 분위기와 비슷해요")와 함께 섞여 나옴(카카오 연동 데모 포인트)
7. (모더레이션) `moderation` → `POST /reports`, `POST /blocks` 로 신고/차단 시연

### C-4. 알아두면 좋은 것
- **태그 = 도메인** — auth/users/trips/media/feed/social/recommend/moderation/account/places/meta/health 로 그룹.
- **응답 코드**: 200/201 성공 · 400 입력오류 · 401 토큰없음/만료 · 403 권한없음 · 404 없음 · 409 충돌.
- **운영자 API**(`PATCH /reports/{id}/status`)는 `.env ADMIN_USER_IDS` 에 든 user id 로 로그인해야 통과(그 외 403).
- **원본 스펙(JSON)**: `http://localhost:3100/docs-json` — 프론트/외부 연동에 그대로 전달 가능.
- **로컬 전용**: 지금은 이 PC에서만. 배포하면 그 URL의 `/docs` 가 그대로 공개 API 문서가 됨(운영에선 보통 비공개 처리).

---

## D. 한 줄 정리
1. **카카오 키 입력·제품 활성화(A-1)** — ✅ 완료, 남은 필수 액션은 A-3 게이트(카카오 로그인 실토큰 e2e, 프론트 연동 시점)뿐.
2. 그 다음 원하는 개발은 Claude에게 요청(B).
3. 확인·시연은 **Swagger `/docs`** 에서 login→Authorize→Execute.
