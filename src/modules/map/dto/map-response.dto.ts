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
