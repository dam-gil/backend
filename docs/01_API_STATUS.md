# Triplog — 데이터/API 현황 문서

> 작성 기준일: 2026-07-05 · 검증 방식: 실제 호출(`test_apis.sh` + 추가 curl)
> 인증키: `.env`의 `accesskey` (공공데이터포털 data.go.kr 공통 일반 인증키)
---

## 1. 요약 — 지금 당장 되는 것 / 안 되는 것

| 구분 | 상태 | 근거 |
| --- | --- | --- |
| TourAPI 4.0 (KorService2) 관광지 조회 6종 | ✅ **동작 확인** | 아래 §2 실측 결과 (resultCode=0000) |
| 관광지 상세(운영시간·요금·이미지) | ✅ **동작 확인** | detailCommon2 / detailIntro2 / detailImage2 |
| 행사·축제 정보 | ✅ **동작 확인** | searchFestival2 → 2026년 481건 |
| 데이터랩 빅데이터(혼잡도·방문자수) | ⚠️ **미신청/미검증** | 별도 활용신청 필요(15128555 등), 엔드포인트 확정 안 됨 |
| 카카오맵 API | ⚠️ **키 미발급** | 앱 키 발급 필요(무료), 코드 아직 없음 |
| 사용자 생성 콘텐츠(영상/사진/기록) | ❌ **자체 구축 대상** | 외부 API 없음 → 스토리지/DB 직접 개발 |

**핵심 결론:** 기획안의 "장소 정보" 축(관광지 검색·상세·축제)은 **키 하나로 지금 전부 실현 가능**. 나머지(혼잡도·지도·UGC)는 추가 신청 또는 자체 개발 영역.

---

## 2. TourAPI 4.0 (KorService2) — 실측 결과

**Base URL:** `https://apis.data.go.kr/B551011/KorService2`
**공통 파라미터:** `serviceKey`, `MobileOS=ETC`, `MobileApp=Triplog`, `_type=json`

| # | 오퍼레이션 | 용도(기획 매핑) | 실측 | 대표 응답 필드 |
| --- | --- | --- | --- | --- |
| 1 | `areaBasedList2` | 지역기반 관광지 목록 | ✅ | title, addr1, contentid, contenttypeid, mapx/mapy, firstimage, cat1~3 |
| 2 | `locationBasedList2` | 좌표기반 주변 관광지 (영상→장소 매칭) | ✅ | 위 + `dist`(거리 m) |
| 3 | `searchKeyword2` | 키워드 검색 | ✅ | 위와 동일 |
| 4 | `searchFestival2` | 행사/축제 (기간별) | ✅ | title, eventstartdate, eventenddate, addr1 |
| 5 | `areaBasedList2` + `contentTypeId=25` | 여행코스 추천 | ✅ | 코스 콘텐츠 |
| 6 | `detailCommon2` | 개요·홈페이지·주소 | ✅ | title, addr1, overview, homepage |
| 7 | `detailIntro2` | 운영시간·휴무·주차·문의 | ✅ | usetime, restdate, infocenter, parking |
| 8 | `detailImage2` | 관광지 이미지(다중) | ✅ | originimgurl, smallimageurl (경포대 7장) |

### 실측 응답 샘플 (강릉 경포대, contentid=125790)

```
detailCommon2 → { title:"강릉 경포대", addr1:"강원특별자치도 강릉시 경포로 365",
                  overview:"강릉 경포대는 강릉을 대표하는 명승지…", homepage:"https://visitgangneung.net" }
detailIntro2  → { usetime:"상시 개방", restdate:"연중무휴", infocenter:"033-640-5119", parking:"가능" }
detailImage2  → totalCount:7, originimgurl:"https://tong.visitkorea.or.kr/cms/resource/46/3501446_image2_1.jpg"
searchFestival2(2026) → totalCount:481, 예: "가족의 달 어린이 축제"
```

### contentTypeId (콘텐츠 유형 코드)

| ID | 유형 | ID | 유형 |
| --- | --- | --- | --- |
| 12 | 관광지 | 32 | 숙박 |
| 14 | 문화시설 | 38 | 쇼핑 |
| 15 | 축제·공연·행사 | 39 | 음식점 |
| 25 | **여행코스** | 28 | 레포츠 |

### 지역코드 (areaCode) 일부

| 코드 | 지역 | 코드 | 지역 |
| --- | --- | --- | --- |
| 1 | 서울 | 32 | 강원특별자치도 |
| 6 | 부산 | 35 | 경북(경주 포함) |
| 39 | 제주 | 37 | 전북(전주 포함) |

---

## 3. 인증 · 할당량 · 제약

| 항목 | 내용 |
| --- | --- |
| 인증키 | data.go.kr 계정 1개 = 공통키 1개. 활용신청한 모든 서비스에 동일 키 사용 |
| 응답 형식 | 기본 XML, `_type=json` 추가 시 JSON |
| 개발계정 트래픽 | 통상 **일 1,000건** (운영계정 신청 시 확대) |
| 정상 응답 | `response.header.resultCode == "0000"` |
| 에러 응답 | `response` 래퍼 없이 다른 형식 → 파싱 전 분기 필요 (예제 코드에 이미 반영됨) |
| **CORS** | 브라우저에서 `apis.data.go.kr` 직접 호출 시 CORS/키노출 문제 → **백엔드 프록시 필수** |

> ⚠️ 보안: 인증키는 절대 프론트엔드에 노출 금지. 프로토타입도 서버 프록시 경유(§ 프로토타입 참고).
> 참고: 문서 상단 기획 예제의 키(`e375d70…`)와 현재 `.env` 키(`ba9e82a…`)가 다름 → **`.env` 키가 유효 검증됨**, 이 키로 통일 권장.

---

## 4. 미확보 / 추가 필요 데이터

| 데이터 | 신청번호 | 현재 상태 | 필요 조치 |
| --- | --- | --- | --- |
| 관광지 집중률 예측(혼잡 위젯) | 15128555 | 미신청 | data.go.kr 활용신청 → 활용매뉴얼로 엔드포인트 확정 |
| 지역별 방문자수 | 15101972 | 미신청 | 동일 |
| 지역별 관광수요 강도 | 15151868 | 미신청 | 동일 |
| 관광지별 연관 관광지 | 15128560 | 미신청 | 추천 고도화 시 활용 |
| 카카오맵 Maps API | — | 앱키 미발급 | Kakao Developers 무료 발급(JS 키) |

---

## 5. 다국어/오디오 자산 (기존 프로젝트 연계)

경주 파일럿(`gyeongju-audio-walk`)에서 확보된 자산 — Triplog로 흡수 가능:
- Odii TourAPI(`/B551011/Odii`)로 경주 유적 39개 × 4개 언어(ko/en/jp/cn2) 메타 확보 (`gyeongju-data.json`)
- 위치기반 스토리·오디오(MP3) URL 확인 (반경 300m 감지 권장)
- 상세는 상위 프로젝트 `PROGRESS.md` 참조
