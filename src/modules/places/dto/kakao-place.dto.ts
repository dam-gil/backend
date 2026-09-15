import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * 카카오 로컬 API 의 place 객체를 **그대로** 받는다.
 *
 * 필드명을 우리 식으로 바꾸지 않는 이유: 프론트가 카카오 응답을 그대로 넘길 수 있어야 매핑 실수가
 * 안 생기고, 서버도 기존 upsertOneKakaoItem() 이 읽는 키와 1:1 이라 변환 계층이 필요 없다.
 */
export class UpsertKakaoPlaceDto {
  @ApiProperty({ example: '23226341', description: '카카오 place id — place_cache contentId 가 `kakao_{id}` 로 파생된다(멱등키)' })
  @IsString()
  @MaxLength(64)
  id!: string;

  @ApiPropertyOptional({ example: '솔향한송정카페', description: '장소명' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  place_name?: string;

  @ApiPropertyOptional({ example: '128.9473094259', description: '경도(카카오 x). 위도와 바뀌지 않게 주의' })
  @IsOptional()
  @IsString()
  x?: string;

  @ApiPropertyOptional({ example: '37.7726104945', description: '위도(카카오 y)' })
  @IsOptional()
  @IsString()
  y?: string;

  @ApiPropertyOptional({ description: '도로명 주소 — 있으면 지번보다 우선. 주소에서 regionId 가 파생된다' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  road_address_name?: string;

  @ApiPropertyOptional({ description: '지번 주소' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address_name?: string;

  @ApiPropertyOptional({
    example: 'CE7',
    description:
      '카카오 카테고리 그룹 코드를 **그대로** 넘길 것(원본 값 수정 금지). ' +
      'CE7=카페 → CAFE, FD6=음식점 → FOOD, AT4=관광명소 → ATTRACTION, CT1=문화시설 → CULTURE, ' +
      'MT1/CS2=마트·편의점 → SHOPPING, **AD5=숙박 → ACCOMMODATION(지도에서 제외됨)**, ' +
      '그 외/미지정 → OTHER 로 지도 마커·검색에 노출된다. ' +
      '⚠️ 예전엔 CE7/FD6 만 받고 나머지는 400 이었는데, 그 탓에 숙박을 코드 없이 보내면 OTHER 로 ' +
      '지도에 떠버렸다(결정 S-1 우회). 이제 전 코드를 받아 서버가 분류한다.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  category_group_code?: string;
}

export class KakaoPlaceUpsertResponseDto {
  @ApiProperty({
    example: 'kakao_23226341',
    description:
      '⚠️ 이 값을 PATCH /trips/{id}/items/{itemId}/location 의 placeContentId 로 사용할 것. ' +
      '카카오 raw place id 를 그대로 넣으면 place_cache 에 없어서 지도 상세·관련 다이어리가 끊긴다.',
  })
  contentId!: string;

  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true, description: '도로명 우선 주소' }) addr1!: string | null;
  @ApiProperty({ nullable: true }) lat!: number | null;
  @ApiProperty({ nullable: true }) lng!: number | null;
  @ApiProperty({ nullable: true, description: 'cafe | food | unknown' }) placeType!: string | null;
  @ApiProperty({ nullable: true, description: '주소(시군구→시도) 또는 좌표에서 파생. 못 풀면 null' })
  regionId!: number | null;
  @ApiProperty({ example: 'kakao' }) source!: string;
}

/** 내 주변 키워드 검색 결과 1건. */
export class NearbySearchItemDto {
  @ApiProperty({ example: '23226341', description: '카카오 place id' }) kakaoId!: string;
  @ApiProperty({ nullable: true }) placeName!: string | null;
  @ApiProperty({ nullable: true, description: '위도(카카오 y 를 정규화)' }) lat!: number | null;
  @ApiProperty({ nullable: true, description: '경도(카카오 x 를 정규화)' }) lng!: number | null;
  @ApiProperty({ nullable: true }) addressName!: string | null;
  @ApiProperty({ nullable: true }) roadAddressName!: string | null;
  @ApiProperty({ nullable: true, description: 'CE7=카페 FD6=음식점 등' }) categoryGroupCode!: string | null;
  @ApiProperty({ nullable: true, description: '카카오 분류 전체 경로' }) categoryName!: string | null;

  @ApiProperty({
    nullable: true,
    description: '중심좌표까지 거리(미터). lat/lng 를 안 보내면 null — 그땐 정확도순이라 거리 개념이 없다',
  })
  distanceMeters!: number | null;

  @ApiProperty({
    type: UpsertKakaoPlaceDto,
    description:
      '⚠️ 카카오 원본 그대로. 이 객체를 **손대지 말고** POST /places/from-kakao 의 body 로 넘길 것 — ' +
      '필드명을 중간에서 바꾸면 매핑 실수가 난다. 거기서 받은 contentId 를 ' +
      'PATCH /trips/{id}/items/{itemId}/location 에 쓰면 핀·장소명·상세·관련 다이어리가 붙는다.',
  })
  kakaoPlace!: UpsertKakaoPlaceDto;
}

export class NearbySearchResponseDto {
  @ApiProperty({ example: '스타벅스' }) query!: string;
  @ApiProperty({ enum: ['distance', 'accuracy'], description: 'lat/lng 를 주면 distance(거리순), 없으면 accuracy(정확도순)' })
  sort!: string;
  @ApiProperty({ description: '카카오가 보고한 전체 매칭 수' }) totalCount!: number;
  @ApiProperty({ type: [NearbySearchItemDto], description: 'sort 기준 정렬됨 — 프론트가 다시 정렬할 필요 없다' })
  items!: NearbySearchItemDto[];
}
