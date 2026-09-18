import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { MAP_CATEGORIES } from '../map-category.util';
import { TRAVEL_MODES } from '../map-directions.service';

/** tap 시 `POST /places/from-kakao` 에 그대로 넘기는 카카오 raw(MAP-BE-016). */
export class MapKakaoRawDto {
  @ApiProperty({ example: '1234567', description: '카카오 place id(마커 placeId 는 `kakao_${id}`)' }) id!: string;
  @ApiProperty({ example: '스타벅스 강남점' }) place_name!: string;
  @ApiProperty({ example: 'CE7', description: 'CE7=카페 FD6=음식점 AT4=관광명소 CT1=문화시설 MT1/CS2=쇼핑' })
  category_group_code!: string;
  @ApiProperty({ example: '서울 강남구 역삼동 …' }) address_name!: string;
  @ApiProperty({ example: '서울 강남구 테헤란로 …' }) road_address_name!: string;
  @ApiProperty({ example: '127.0276', description: '경도(x)' }) x!: string;
  @ApiProperty({ example: '37.4979', description: '위도(y)' }) y!: string;
}

export class MapPlaceItemDto {
  @ApiProperty({ example: '126508', description: 'TourAPI contentId 또는 kakao_ 접두 id' }) placeId!: string;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true }) addr1!: string | null;
  @ApiProperty({ description: '위도' }) lat!: number;
  @ApiProperty({ description: '경도' }) lng!: number;
  @ApiProperty({ enum: MAP_CATEGORIES, description: '숙박(ACCOMMODATION)은 지도에서 제외되어 이 값으로 안 나옴' })
  categoryCode!: string;
  @ApiProperty({ description: '현재 로그인 유저의 찜 여부' }) saved!: boolean;

  @ApiPropertyOptional({
    type: MapKakaoRawDto,
    description:
      '**라이브 카카오 마커에만** 실린다(place_cache 에 이미 있는 마커는 없음). 이 마커는 아직 캐시에 없어서 ' +
      'tap 하면 상세가 503 이므로, 프론트가 tap 시점에 이 객체를 그대로 `POST /places/from-kakao` 로 보내 ' +
      'contentId 를 받은 뒤 `GET /map/places/{contentId}` 를 부를 것. 화면 결과 자체는 저장되지 않는다(ephemeral).',
  })
  kakaoRaw?: MapKakaoRawDto;
}

export class MapMarkersResponseDto {
  @ApiProperty({ type: [MapPlaceItemDto], description: '좌표 미확인·숙박은 제외됨. 찜이 없으면 빈 배열' })
  items!: MapPlaceItemDto[];
  @ApiProperty() total!: number;
}

export class MapBboxResponseDto {
  @ApiProperty({ type: [MapPlaceItemDto], description: '영역 안의 장소(동일 placeId 중복 없음). 빈 영역이면 빈 배열' })
  items!: MapPlaceItemDto[];
  @ApiProperty() total!: number;

  @ApiProperty({ description: 'limit 을 넘겨 잘렸는지 — true 면 더 확대해서 다시 조회하도록 유도' })
  truncated!: boolean;

  @ApiProperty({ example: 'place_cache', description: '이 결과가 나온 데이터 소스(place_master 로 전환 예정)' })
  source!: string;

  @ApiProperty({
    example: 'partial',
    description:
      'partial = place_cache 는 "한 번이라도 조회된 적 있는 장소"만 쌓이는 캐시라 아직 데이터가 없는 영역이 있음. ' +
      'canonical Place master 로 전환되면 full 이 된다 — 프론트는 partial 일 때 "이 지역은 데이터가 적어요" 안내를 띄우는 걸 권장',
  })
  coverage!: string;

  @ApiProperty({
    example: false,
    description:
      '⚠️ MAP-BE-003 의 "ACTIVE 장소만" 조건 충족 여부. place_cache 에는 운영상태 컬럼이 없고 ' +
      '(PlaceStatus 는 canonical Place master 전용) master 가 아직 비어 있어 현재는 false — ' +
      '좌표 유효·숙박 제외·카테고리 필터까지만 적용된 상태. Place master 전환 시 true 가 된다',
  })
  activeFilter!: boolean;
}

/**
 * 지도 검색 결과 1건 — 마커용 공통 필드(MapPlaceItemDto)에 하이브리드 전용 필드를 얹었다.
 * 기존 필드는 그대로라 프론트 무회귀(추가 필드는 안 읽으면 그만).
 */
export class MapSearchItemDto extends MapPlaceItemDto {
  @ApiProperty({
    nullable: true,
    description: '현위치(lat·lng)까지 직선거리(m). 현위치를 안 보냈으면 null — 그땐 정확도순이라 거리 개념이 없다',
  })
  distanceMeters!: number | null;

  @ApiProperty({
    example: ['tour', 'kakao'],
    description: '이 항목이 나온 출처. 둘 다면 같은 실물로 판정해 병합된 것(이름 완전일치 + 좌표 500m 이내)',
  })
  sources!: string[];

  @ApiProperty({ nullable: true, description: 'TourAPI contentId — 사진·소개가 붙는 상세의 키. 카카오에만 있는 장소면 null' })
  tourContentId!: string | null;

  @ApiProperty({ nullable: true, description: '카카오 place id(접두 없는 원본). TourAPI 에만 있는 장소면 null' })
  kakaoPlaceId!: string | null;
}

export class MapSearchResponseDto {
  @ApiProperty({
    type: [MapSearchItemDto],
    description:
      'TourAPI(관광 데이터셋) + 카카오(일반 상호)를 합친 결과. 숙박·무좌표·미선택 카테고리는 서버에서 ' +
      '걸러져 요청 rows 보다 적을 수 있다. ⚠️ 지도 마커는 lat/lng 로 찍고, tap 상세는 placeId 로 조회할 것 ' +
      '— 병합된 항목은 좌표가 카카오(건물 단위로 정확), placeId 가 TourAPI(상세가 풍부) 로 서로 다른 출처다.',
  })
  items!: MapSearchItemDto[];
  @ApiProperty() total!: number;

  @ApiProperty({
    example: [],
    description: '이번 요청에서 응답하지 못한 소스(부분 격리). 예: ["kakao"] 면 TourAPI 결과만 담겨 있다',
  })
  degradedSources!: string[];
}

export class MapPlaceDetailResponseDto {
  @ApiProperty({ type: Object, nullable: true, description: '기존 GET /places/{id} 의 common(TourAPI 원본)' })
  common!: Record<string, unknown> | null;
  @ApiProperty({ type: Object, nullable: true, description: '기존 intro' }) intro!: Record<string, unknown> | null;
  @ApiProperty({ type: [String] }) images!: string[];
  @ApiProperty({ type: [Object] }) related!: Record<string, unknown>[];
  @ApiProperty({ type: [Object] }) course!: Record<string, unknown>[];

  @ApiProperty() placeId!: string;
  @ApiProperty({ nullable: true }) lat!: number | null;
  @ApiProperty({ nullable: true }) lng!: number | null;
  @ApiProperty({ enum: MAP_CATEGORIES }) categoryCode!: string;
  @ApiProperty({ description: 'MAP-BE-005 — 현재 유저의 찜 여부' }) saved!: boolean;
  @ApiProperty({ description: 'MAP-BE-005 — 이 장소를 방문한 공개·완료 다이어리 수' }) diaryCount!: number;
  @ApiProperty({
    required: false,
    description: 'MAP-BE-009 — 현위치(lat·lng) 쿼리를 준 경우에만 존재하는 직선거리(km). 안 주면 이 키 자체가 없음(0km 와 구분). 길찾기 실이동거리는 P4',
  })
  distanceKm?: number;
}

// MAP-BE-008 — 관련 다이어리 카드(기획 스샷: 썸네일·제목·작성자·날짜·좋아요수 2열 리스트)
export class MapDiaryCardDto {
  @ApiProperty({ example: '12' }) tripId!: string;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true, description: '표지 미디어 썸네일 presigned URL(표지 없거나 인코딩 미완이면 null)' })
  thumbnailUrl!: string | null;
  @ApiProperty({ description: '작성자 닉네임(탈퇴 작성자의 다이어리는 목록에서 제외됨)' }) authorNickname!: string;
  @ApiProperty({ nullable: true }) publishedAt!: string | null;
  @ApiProperty() likeCount!: number;

  @ApiProperty({ description: '이 다이어리를 저장(북마크)한 사람 수 — 랭킹 가중치가 가장 큰 신호' })
  saveCount!: number;

  @ApiProperty({ description: '현재 로그인 사용자가 저장했는지(장소 찜의 saved 와 같은 의미)' })
  isSaved!: boolean;
  @ApiProperty({ description: '랭킹 점수 = 5×저장 + 3×좋아요 + 1×시청(각 항 log1p 감쇠). 아래 signals 참고' })
  relevanceScore!: number;
}

export class MapDiaryListResponseDto {
  @ApiProperty({ type: [MapDiaryCardDto], description: 'COMPLETED+PUBLIC·미삭제·작성자 활성·차단 아님만. 없으면 빈 배열' })
  items!: MapDiaryCardDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
  @ApiProperty() hasNext!: boolean;

  @ApiProperty({
    type: Object,
    example: { like: 'available', save: 'not_collected', view: 'not_collected' },
    description:
      '⚠️ 랭킹 신호별 실제 집계 여부. save 는 다이어리 저장 모델이 레포에 없고, view 는 집계 코드·데이터가 없어 ' +
      '둘 다 0으로 들어간다 — 즉 현재 점수는 실질 3×likeCount 라 정렬이 "좋아요순 → 최신순"으로 축약된다. ' +
      '시청/노출 신호 집계는 MAP 트랙이 아니라 search 트랙(SEARCH-DATA) 소관이다.',
  })
  signals!: Record<string, string>;

  @ApiProperty({ description: 'log1p 감쇠 적용 여부(신호가 1개뿐인 현재는 순위 불변)' }) damping!: boolean;
}

// ── MAP-BE-010/011 — 공통 경로 결과(MAP-DATA-011) ─────────────────────────
export class RoutePointDto {
  @ApiProperty() lat!: number;
  @ApiProperty() lng!: number;
}

export class RouteCostDto {
  @ApiProperty({ required: false, description: 'provider 가 준 경우에만 존재(예상 택시요금)' }) taxiFare?: number;
  @ApiProperty({ required: false, description: 'provider 가 준 경우에만 존재(통행료)' }) tollFare?: number;
}

export class NormalizedRouteDto {
  @ApiProperty({ example: 'recommended', description: 'recommended | alternative — API 가 실제로 준 경로만 표기(가짜 대안 생성 안 함)' })
  routeType!: string;
  @ApiProperty({ example: 6308 }) distanceMeters!: number;
  @ApiProperty({ example: 1096 }) durationSeconds!: number;
  @ApiProperty({ required: false, type: RouteCostDto }) cost?: RouteCostDto;
  @ApiProperty({ type: [RoutePointDto], description: '경로 좌표열({lat,lng}) — provider 의 [lng,lat] flat 배열을 서버가 변환' })
  polyline!: RoutePointDto[];
}

export class DirectionsResponseDto {
  @ApiProperty({ enum: [...TRAVEL_MODES], example: 'CAR', description: '요청한 이동수단이 그대로 반환된다(서버 무상태).' }) mode!: string;

  @ApiProperty({
    description:
      '⚠️ 실제로 경로가 나오는 수단은 CAR 뿐이다. TRANSIT/WALK/BICYCLE 은 false 로 반환되며 에러가 아니라 정의된 상태다. ' +
      '카카오 모빌리티 REST 가 vehicle 파라미터를 조용히 무시하고 자동차 경로를 그대로 주기 때문에(실측 확인) ' +
      '되는 척하지 않고 명시적으로 미지원 처리한다',
  })
  supported!: boolean;

  @ApiProperty({ required: false, example: 'PROVIDER_UNSUPPORTED', description: 'supported=false 일 때의 사유' })
  reason?: string;

  @ApiProperty({ nullable: true, example: 'kakao-mobility', description: '미지원이면 null(외부 호출 자체를 안 함)' })
  provider!: string | null;

  @ApiProperty({ type: [NormalizedRouteDto], description: '미지원이거나 경로를 못 찾으면 빈 배열' })
  routes!: NormalizedRouteDto[];
}

// ── MAP-BE-013 — 외부 안내(내비) 연결 파라미터 ────────────────────────────
export class NavigateResponseDto {
  @ApiProperty({ enum: [...TRAVEL_MODES], example: 'CAR' }) mode!: string;
  @ApiProperty() supported!: boolean;
  @ApiProperty({ required: false }) reason?: string;
  @ApiProperty({ nullable: true, description: '카카오 앱 딥링크(모바일). CAR=kakaonavi://navigate, 그 외=kakaomap://route. 출발지는 싣지 않는다' })
  deepLink!: string | null;
  @ApiProperty({ nullable: true, description: '웹 폴백 URL(앱 미설치 시). CAR=map.kakao.com/link/to, 그 외=m.map.kakao.com/scheme/route' })
  webUrl!: string | null;
  @ApiProperty({ description: '자체 turn-by-turn 은 구현하지 않는다 — SDK/외부 앱으로 연결만 한다' })
  handoff!: string;
}
