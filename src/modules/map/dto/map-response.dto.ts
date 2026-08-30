import { ApiProperty } from '@nestjs/swagger';
import { MAP_CATEGORIES } from '../map-category.util';

export class MapPlaceItemDto {
  @ApiProperty({ example: '126508', description: 'TourAPI contentId 또는 kakao_ 접두 id' }) placeId!: string;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true }) addr1!: string | null;
  @ApiProperty({ description: '위도' }) lat!: number;
  @ApiProperty({ description: '경도' }) lng!: number;
  @ApiProperty({ enum: MAP_CATEGORIES, description: '숙박(ACCOMMODATION)은 지도에서 제외되어 이 값으로 안 나옴' })
  categoryCode!: string;
  @ApiProperty({ description: '현재 로그인 유저의 찜 여부' }) saved!: boolean;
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

export class MapSearchResponseDto {
  @ApiProperty({ type: [MapPlaceItemDto], description: '숙박·무좌표·미선택 카테고리는 서버에서 걸러져 요청 rows 보다 적을 수 있음' })
  items!: MapPlaceItemDto[];
  @ApiProperty() total!: number;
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
