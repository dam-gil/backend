# Triplog 문서 인덱스

> 이 폴더는 Triplog의 **제품 기획**과 **기술 설계**를 함께 담는다.
> 새로 합류하거나 오랜만에 돌아왔다면 **이 파일부터** 읽고 아래 순서로 진행한다.

---

## 문서 지도

### 📐 제품 기획 (planning/) — "무엇을 만드는가"의 단일 소스
| 문서 | 내용 |
| --- | --- |
| [planning/00_OVERVIEW.md](./planning/00_OVERVIEW.md) | 서비스 정의·의도·차별성·**통합 MVP 범위**·미결 결정 로그 (여기부터 읽기) |
| [planning/01_MAIN_SERVICE.md](./planning/01_MAIN_SERVICE.md) | 메인 서비스: 여행 Start/END·앱내 카메라·위치기록·타임라인·피드·지도 |
| [planning/02_AI_RECOMMENDATION.md](./planning/02_AI_RECOMMENDATION.md) | AI 여행 추천: 데이터·추천방식·알고리즘·결과구성·화면·MVP |
| [planning/03_PRIVACY_SECURITY.md](./planning/03_PRIVACY_SECURITY.md) | 개인정보·위치정보·앱스토어 대응·보안설계·운영정책(신고/차단)·개발자 준비목록 |
| [planning/04_CONSENT_TERMS.md](./planning/04_CONSENT_TERMS.md) | 동의서·약관 초안 전문 (회원가입 동의/각 동의서 문구) |

### 🔧 기술 검증·설계 (기존)
| 문서 | 내용 |
| --- | --- |
| [00_PROTOTYPE_STATUS.md](./00_PROTOTYPE_STATUS.md) | 프로토타입 현황(되는 것/안 되는 것/실행법) |
| [01_API_STATUS.md](./01_API_STATUS.md) | 실측한 TourAPI 현황 |
| [02_FEASIBILITY.md](./02_FEASIBILITY.md) | 기능별 실현성 판정 + 리스크 + 개발순서 |
| [03_TODO.md](./03_TODO.md) | 실행 투두 — 외부 준비(Phase 1) + **서버 빌드 B1~B9** |
| [04_BACKEND_DESIGN.md](./04_BACKEND_DESIGN.md) | 백엔드 설계 (**NestJS** 확정본) — 아키텍처·Prisma 스키마·미디어 파이프라인·API 명세·B1~B9 순서 |
| [05_BUILD_PROGRESS.md](./05_BUILD_PROGRESS.md) | **빌드 현황(진행보고 단일 소스)** — B1~B8 완료 내역·API 목록·로컬 실행법·검증 근거·남은 작업 |
| [06_TAGGING_SCHEME.md](./06_TAGGING_SCHEME.md) | **다축 태깅 분석** — TourAPI 실측 분포 + 10개 축(테마·동행·시간·계절·비용·접근…) 매핑(다차원 추천점수 근거) |
| [07_NEXT_STEPS.md](./07_NEXT_STEPS.md) | **내 다음 작업 + Swagger 사용법** — 사람이 할 일(카카오 키·신청·결정) · Claude에 시킬 개발 · Swagger 시연 골든패스 |

---

## 지금 상태 한눈에 (2026-07-16 기준)
- ✅ **Phase 0 완료**: TourAPI 실호출 검증 + 동작 프로토타입(검색→상세→축제/코스)
- 📝 **기획 문서화 완료**: 메인/AI추천/보안/동의서 4종을 `planning/`으로 정리
- ✅ **핵심 결정 확정(2026-07-11)**: NestJS 스택 · 공개범위 2단계 · 친구 후순위 · TourAPI 우선 (00_OVERVIEW §8)
- ✅ **백엔드 B1~B8 완료·실검증**: 스캐폴딩·TourAPI·인증·여행기록·미디어·피드/소셜·모더레이션·추천
- ✅ **GitHub 연결 + Swagger 문서**: `github.com/dam-gil/backend` · 서버 실행 후 `/docs`
- ⏭ **다음**: 카카오 연동(`.env` REST 키) · 미디어 BullMQ 큐잉 · 배포/CI → [05_BUILD_PROGRESS §0](./05_BUILD_PROGRESS.md)
- 📊 **진행보고는 [05_BUILD_PROGRESS.md](./05_BUILD_PROGRESS.md) 가 단일 소스** (§0 재개지점 · §2 완료표 · §6 남은작업)

## 읽는 순서 (역할별)
- **기획 검토**: `planning/00 → 01 → 02 → 03 → 04`
- **서버 개발**: `planning/00`(범위·미결) → `03`(컴플라이언스 필수기능) → `02_FEASIBILITY` → `04_BACKEND_DESIGN`(개정 후)
- **약관/스토어 등록**: `planning/03 → 04`
