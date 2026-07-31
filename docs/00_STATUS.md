# Triplog 백엔드 — 상태 (단일 진실 소스)

> 기준일: 2026-07-31 · 이 문서가 "지금까지 완료된 것 / 다음에 할 것"의 단일 기준이다.
> 태스크를 새로 진행할 때는 **여기부터 갱신**한다. 세부 구현 이력은 [05_BUILD_PROGRESS.md](./05_BUILD_PROGRESS.md), 사람이 해야 할 액션은 [07_NEXT_STEPS.md](./07_NEXT_STEPS.md) 참고.
> 동기화 상태: git(`origin/main`) = 로컬 = EC2(`43.201.230.238` / `dam-gil.duckdns.org`) — 코드 기준 완전 일치(2026-07-31 확인, 아래 커밋까지 반영).

---

## ✅ 완료 — 서버 기반 태스크 (COM-SRV)

| 항목 | 근거 |
| --- | --- |
| **COM-SRV-001** 환경/DB 분리 | 로컬 `docker-compose.yml`(PostGIS+Redis+minio, 또는 PGlite/s3rver 대체) vs 운영 `docker-compose.prod.yml`(EC2, app+db 2개만) + `.env`/`.env.example` 분리(`.env`는 `.gitignore`) — [08_DEPLOYMENT.md §2-3](./08_DEPLOYMENT.md) |
| **COM-SRV-002** 서버+HTTPS | AWS EC2(t4g.small, ap-northeast-2) 단일 인스턴스 배포(2026-07-28, [08_DEPLOYMENT.md](./08_DEPLOYMENT.md)) + Caddy 자동 Let's Encrypt HTTPS(`dam-gil.duckdns.org`, 커밋 `05f517d`, 2026-07-31), 직접 IP HTTP 접근도 병행 유지 |
| **COM-SRV-003** 관계형 DB+CRUD | `prisma/schema.prisma`(PostgreSQL) + B1~B9 전체 CRUD 모듈(인증/여행기록/미디어/피드·소셜/모더레이션/추천/코스) — [03_TODO.md](./03_TODO.md) Phase 2 |
| **COM-SRV-004** 인증·암호화·접근제어(+계정삭제 완전 purge) | 이메일 가입/로그인 JWT(access/refresh)+bcryptjs 해시, `JwtAuthGuard`/`AdminGuard`(B3/B7) + `DELETE /account` 전체 데이터 purge — Prisma 스키마 전체 userId 참조 테이블 감사 후 누락돼 있던 `Course`/`CourseEvent`/`BehaviorLog` purge 추가·라이브 재검증 완료(커밋 `8ff3d21`, 2026-07-31) |
| **COM-SRV-005** 로깅/관측 | 요청 응답시간/requestId 미들웨어(`d2c41e2`) + 외부 API(TourAPI/카카오) 성공·실패·소요시간 로깅(`f498bb5`) + 에러 구조화 로깅+마스킹 정책(`99a195b`) — 실 트래픽(정상/4xx/404/외부API실패)으로 라이브 검증, 시크릿 0건 유출 확인. 정책 문서: [04_BACKEND_DESIGN.md §6.4](./04_BACKEND_DESIGN.md) |

---

## ✅ 완료 — 그 외

| 항목 | 근거 |
| --- | --- |
| **AI-SRV-002** API 키 관리·비노출 | `TOUR_API_KEY`/`KAKAO_REST_KEY`/`JWT_SECRET` 등 `.env`에만 존재(git 밖), 로그에는 마스킹 유틸(`log-format.ts`)로 절대 원문 노출 안 함(COM-SRV-005 검증 시 실 키 값으로 grep해 0건 확인) |
| **추천/코스 엔진(B8/B9)** | 다축 규칙기반 추천(`tag-rules.ts`/`course-score.ts`) + 다일차 코스 생성(`course-assembly.ts`/`courses.service.ts`), 실 TourAPI 검증 — [05_BUILD_PROGRESS.md §2](./05_BUILD_PROGRESS.md) |
| **카카오 로그인·Local 연동** | `POST /auth/kakao`(에러 경로 검증 완료, 실토큰 e2e는 미완료 — 아래 참고) + 카카오 Local 카페·맛집 개인화 레인(`kakao-local.service.ts`), 2026-07-29 |
| **QA Tier-1 버그픽스** | mustInclude/liked 오매칭(`5321564`) · 역사 랜드마크 오분류(`bfe796c`) · 다일차 레인 균형+유사상품군 dedup(`62ae7d9`) · 시나리오 스냅샷 갱신(`d50eee9`) — 4건 모두 EC2 라이브 스모크 검증 완료(2026-07-31: 첨성대→역사문화, 해운대해수욕장 mustInclude 정확 매칭 확인) |
| **배포/백업/복원** | EC2 Docker Compose 배포 + 일일 PostgreSQL 백업(S3, IAM 역할) + 복원 리허설 완료 — [08_DEPLOYMENT.md](./08_DEPLOYMENT.md) |

---

## ⬜ 미완료 / 다음 (태스크 후보)

| 항목 | 비고 |
| --- | --- |
| **AI-SRV-003** 관광데이터 정기수집 스케줄러 | data.go.kr 운영계정 전환(일 1,000건 한도 상향) 신청·승인 대기 — [03_TODO.md](./03_TODO.md) 1-1/1-4 |
| QA Tier-2 (mood 커버리지) | 사용자 제시 항목 — 상세 근거는 별도 태스크 착수 시 정의 |
| QA Tier-3 결정 (지역단위·취향 카테고리) | 사용자 제시 항목 — 상세 근거는 별도 태스크 착수 시 정의 |
| `prisma migrate` 전환 | 현재 `prisma db push`(스키마 동기화만, 마이그레이션 이력 없음) — 실데이터 축적 전에 전환 권장, [08_DEPLOYMENT.md](./08_DEPLOYMENT.md) |
| 카카오 로그인 실토큰 e2e | **출시 전 필수 검증 게이트** — Redirect URI 등록 + 실계정 로그인 동의 필요, 프론트 카카오 로그인 연동 시점에 실행 — [07_NEXT_STEPS.md](./07_NEXT_STEPS.md) A-3 |
| `place_cache` 연결 | 상세 DB 미러 적재(현재 요청 시점 즉석 계산) → 추천 축 영속화·TourAPI 쿼터 절감 — B2/B4/B8 잔여 |
| 프론트 연동 (CORS·테스트계정) | `CORS_ORIGINS` env로 실제 프론트 도메인 등록 필요(현재 로컬 개발 포트만 기본 허용), 프론트엔드는 별도 담당 |

---

## 베이스라인

`baseline-com-srv-2026-07-31` 태그 — COM-SRV-001~005(서버 기반 태스크) 완료 + AI 추천/코스 엔진(B8/B9)·카카오 연동·AWS 배포/HTTPS 포함 시점. 이 태그 이후로는 태스크 단위 개발이 이 문서 갱신과 함께 진행된다.
