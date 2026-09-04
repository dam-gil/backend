# Punch List — 남은 과제

> 작성 2026-09-04. 각 항목은 **실측으로 확인된 것만** 적는다(추정은 그렇다고 표시).
> 우선순위: 🔴 다음 배포 전 필수 / 🟡 외부 결정 대기 / 🟢 후순위·무해

---

## 🔴 다음 배포 전

### 1. rsync 에 `.last_good_tag` 예외 추가 — 롤백 안전망 보존
**소유자**: 배포 담당

`/home/ubuntu/triplog-backend/.last_good_tag` 는 `deploy.sh` 가 롤백 대상 이미지 태그를 기록하는
파일인데 레포에 없어서 `rsync --delete` 가 지운다. 지워진 상태로 배포하면 그 회차의 **자동 롤백이
비활성**이 되고, 정리 단계가 **직전 정상 이미지까지 삭제**한다.

2026-09-02 배포에서 실제로 발생했다(배포는 성공했으나 롤백 불가 상태였음).
조치: 배포 rsync 명령에 `--exclude '.last_good_tag'` 고정. 자세한 건 `11_PROVISIONING_RUNBOOK.md` 참고.

---

## 🟡 기획·법무 결정 대기

### 2. 약관·개인정보처리방침 실문안 + 호스팅 URL
**소유자**: 법무·기획 → 확보 후 백엔드가 등록

현재 `service_documents` 0행이라 `GET /settings/documents/terms` 가 **404 `DOCUMENT_NOT_FOUND`** 다.
회원가입·설정 화면의 약관 링크가 동작하지 않는다.

⚠️ **`npm run documents:seed` 로 채우면 안 된다.** 시드에 든 URL 이 `damgil.example.com`(RFC 2606
예약 도메인)이라 죽은 링크이고, 넣으면 "약관 있음(200)"인데 링크가 죽은 상태가 되어 **지금의 404 보다 나쁘다.**

필요한 것: ① 실제 문안 ② 호스팅 URL ③ 관리자 API `POST /settings/documents` 로 등록.
`ServiceDocument` 는 본문이 아니라 URL 만 저장하는 구조다.

### 3. 축제 DB 적재 여부 — "통합검색에 축제를 넣는가"
**소유자**: 기획

- `GET /festivals`(TourAPI 라이브)는 **이미 정상**(운영 279건). 사용자 기능에 지장 없다.
- DB 가 필요한 건 `GET /festivals/db`, `GET /search/festivals` 뿐이고 현재 `festivals` 0행이다.
- 적재하려면: `preprocess-festivals.ts`(npm 명령 없음, 운영 가드 있음), 시군구 232개 순회로
  TourAPI 232콜+ , 축제 건수만큼 카카오 역지오코딩.
- ⚠️ **갱신 스케줄이 없다.** 날짜성 데이터라 1회 적재만으로는 금방 낡는다 — 배치 설계가 함께 필요.

→ 통합검색 범위에 축제가 포함되는지 정해지면 그때 설계·적재.

---

## 🟢 후순위 · 무해

### 4. 미배선 테이블 — `region_profiles`, `region_adjacencies`
**소유자**: 백엔드 / 급하지 않음

| 테이블 | prod | 쓰기 코드 | 읽기 코드 |
|---|---|---|---|
| `region_profiles` | 0 | **없음** | **없음** |
| `region_adjacencies` | 14 | `region:preprocess` | **없음** |

- `region_profiles` 는 "미리 계산해 저장하는 캐시" 설계였으나 **구현되지 않았고**, 콜드스타트 유사지역
  추천은 `courses.service.ts` `coldStartNotice()` 가 **매 요청 즉석 계산**으로 대체하고 있다.
  `coastal`·`urbanity`·`transportHint` 컬럼과 `isCoastal()`·`urbanityOf()` 함수는 호출부가 0곳이다.
- `region_adjacencies` 도 **읽는 코드가 없다**. `findSimilarRegion()` 은 코사인 유사도 +
  `region_similarity_overrides` 만 쓴다.

→ 데이터 갭이 아니라 **미구현 설계 잔재**다. 시드할 것이 없다.
선택지: ⓐ 현행 유지(즉석 계산이 동작하므로 무해) ⓑ 성능 이슈 시 캐시 테이블로 채우기 ⓒ 미사용 정리.

### 5. 운영 `region:preprocess` 재실행 — 인접관계 14 → 60행
**소유자**: 백엔드 / 소비처가 없어 급하지 않음

`feature/fix-sido-adjacency` 에서 시·도 매칭을 이름 조각 → `areaCode` 로 고쳤다(머지 대기).
로컬 재실행 시 인접관계 60행(30쌍 × 2방향) + 별칭 2건, 경고 0건. 운영은 아직 14행 + 경고 21건.

멱등이라 재실행은 안전하지만 §4 대로 **읽는 코드가 없어** 체감 효과는 없다. 머지·배포 후
사람이 직접 실행:
```bash
ssh -i ~/.ssh/triplog-key.pem ubuntu@<host> \
  "cd /home/ubuntu/triplog-backend && docker compose -f docker-compose.prod.yml exec -T app npm run region:preprocess"
```

### 6. `SearchQueryDto.regionId` 설명이 라우트별로 안 맞음
**소유자**: 백엔드 / 문서 이슈

공용 DTO 라 `regionId` 설명이 "q 없이도 사용 가능"인데, 이건 `/search/festivals`·`/search/diaries`
에만 해당한다. **`/search/regions` 는 `regionId` 를 아예 안 쓰고 `q` 가 필수**라 `regionId` 만 주면 400 이다
(의도된 동작이지만 문서가 오해를 부른다). 라우트별 `@ApiQuery` 설명 분리 필요.

### 7. 백업 스크립트 — 레포 템플릿 vs 서버 실동작본
**소유자**: 인프라 / 문서화로 충분

레포 `scripts/deploy/backup-postgres.sh` 는 S3 버킷이 `__S3_BUCKET__` 플레이스홀더인 **템플릿**이다.
그대로 돌리면 덤프는 되지만 업로드가 실패한다. 실동작본은 서버 `/opt/triplog/backup-postgres.sh` 이고
`/etc/cron.d/triplog-backup` 이 매일 18:00 root 로 실행한다(`ubuntu` crontab 이 아니라 헷갈리기 쉽다).

→ 레포 파일 상단에 "템플릿이며 서버 배치본은 `/opt/triplog/`" 주석을 달거나, 파일명을
`backup-postgres.template.sh` 로 바꿔 구분.

### 8. 무한증가 배열 — 페이징 미적용 목록
**소유자**: 백엔드 / 사용자 증가 전까지 무해

전량 반환이라 사용자 데이터가 쌓이면 응답이 무한정 커진다. 현재는 전부 0~2행이라 무증상.

`GET /blocks` · `GET /saves` · `GET /reports/me` · `GET /inquiries/me` · `GET /courses/mine`

→ 표준형 `{ items, page, pageSize, hasNext, total? }` 적용(공통 유틸
`src/common/pagination/paginate.ts` 재사용).

### 9. 공모전 제출 문서 — 공공데이터 활용 내역 정정
**소유자**: 기획 / 제출 전

2026-09-03 코드 감사 결과와 제출 문서 주장이 어긋난다.

- **과다 주장**: "카카오페이 간편결제로 관광상품·티켓 구매" — **결제 코드가 존재하지 않는다**
  (`payment`·`kakaopay`·`checkout`·`purchase`·`ticket` 전부 0건, 결제 SDK 의존성 0건, 관련 모델 0개).
  실제 카카오 연동은 로그인(kauth/kapi)·로컬(dapi, 카페·맛집 보강)·모빌리티(길찾기)뿐이다.
- **부정확**: "`locationBasedList` 로 지도 마커 렌더" — 지도 마커는 찜 목록과 `place_cache` DB 에서
  나온다. `locationBasedList2` 는 `/places/nearby`·`/recommend/now` 용이다.
- **누락**: 실제로 쓰는데 문서에 없는 오퍼레이션 — `detailImage2`, `detailInfo2`,
  `searchFestival2`, `areaBasedList2`, `areaCode2`, `categoryCode2`.
- 전 오퍼레이션이 **v2**(`searchKeyword2` 등)이고 서비스는 `B551011/KorService2` 단일이다.
