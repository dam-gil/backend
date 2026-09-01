# API 스펙 스냅샷

핸드오프 문서에서 **요청·응답 계약을 실물과 대조**할 때 쓰는 OpenAPI 조각들이다.
설명을 덧붙이지 않고 스펙 원문을 그대로 잘라낸 스냅샷이라, 코드가 바뀌면 **반드시 다시 뽑아야 한다**.

## 파일

| 파일 | 내용 |
|---|---|
| `map-openapi.json` | 지도(MAP) 트랙 7개 라우트 + 참조 스키마 18개 |

## 다시 뽑는 법

```bash
npm run swagger:dump                                   # 빌드 후 dist 기준으로 /tmp/swagger.json 생성
npx ts-node scripts/audit/extract-map-spec.ts          # docs/api/map-openapi.json 갱신
```

⚠️ **스펙은 반드시 빌드 산출물에서 뽑는다.** `nest-cli.json` 의 `@nestjs/swagger` CLI 플러그인은
빌드타임 TS 트랜스포머라, `ts-node` 로 소스를 직접 로드해 문서를 만들면 플러그인이 돌지 않아
`@Query() dto: XxxDto` 로 받는 **쿼리 파라미터가 스펙에서 통째로 사라진다.**
실제로 이걸 모르고 "지도 검색·bbox 에 파라미터 문서화가 없다"는 오진을 낸 적이 있다.
`scripts/dump-swagger.ts` 는 dist 가 없으면 아예 실패하도록 막아 뒀다. 자세한 배경은
`docs/10_BACKEND_GUIDE.md` §6-4 참고.

## 이 스냅샷을 읽을 때 주의할 점

지도 응답에는 "아직 못 하는 것"을 숨기지 않고 드러내는 플래그가 들어 있다 — 값만 보지 말고
description 을 같이 읽을 것.

- `MapBboxResponseDto.coverage` — `partial` 이면 place_cache 가 "한 번이라도 조회된 적 있는 장소"만
  쌓이는 캐시라 데이터가 없는 영역이 있다는 뜻. Place master 전환 시 `full` 이 된다.
- `MapBboxResponseDto.activeFilter` — 운영상태 컬럼이 없어 현재 `false`(ACTIVE 필터 미적용).
- `MapDiaryListResponseDto.signals` — `save`·`view` 는 아직 집계되지 않아 점수가 실질 좋아요순으로 축약된다.
- `DirectionsResponseDto.supported` — 실제로 경로가 나오는 수단은 `CAR` 뿐이고, 나머지 3종은
  에러가 아니라 `supported:false` + `reason:PROVIDER_UNSUPPORTED` 로 **200** 이 온다.
- `distanceKm`(장소 상세, 현위치를 준 경우에만 존재하는 직선거리) 와
  `NormalizedRouteDto.distanceMeters`(경로 실이동거리) 는 다른 값이다.
- `POST /map/directions/navigate` 의 body 에는 **출발지(origin)를 넣지 않는다** — 내비 앱이 현위치를
  잡으므로 불필요하고, 딥링크에 출발지를 싣지 않는다는 결정과도 맞지 않는다.
