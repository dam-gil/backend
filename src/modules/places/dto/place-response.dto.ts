import { ApiProperty } from '@nestjs/swagger';

/**
 * TourAPI 프록시 응답 공통 모양(nearby/search/festivals/courses 프록시). `items` 내부 필드는 TourAPI
 * 원본 응답을 그대로 통과시켜서(콘텐츠 유형마다 필드가 다름 — 관광지/축제/코스 등) 고정 스키마로
 * 못 박지 않고 object 로 문서화한다(허위로 고정 스키마를 주장하지 않기 위함, 실제 값은 TourAPI 문서 참고).
 */
export class TourApiResultDto {
  @ApiProperty({ example: 42 })
  totalCount!: number;

  @ApiProperty({ type: [Object], description: 'TourAPI 원본 item 객체 배열(콘텐츠 유형별로 필드가 다름)' })
  items!: Record<string, unknown>[];

  @ApiProperty({ required: false, description: 'true 면 TourAPI 장애로 place_cache 폴백 결과(AI-SRV-012)' })
  degraded?: boolean;
}

export class PlaceRelatedDto {
  @ApiProperty() contentId!: string;
  @ApiProperty() contentTypeId!: string;
  @ApiProperty() title!: string;
  @ApiProperty() addr1!: string;
  @ApiProperty() dist!: string;
  @ApiProperty() img!: string;
}

export class PlaceCourseRefDto {
  @ApiProperty() num!: number;
  @ApiProperty() name!: string;
  @ApiProperty() overview!: string;
  @ApiProperty() img!: string;
  @ApiProperty() contentId!: string;
}

export class PlaceDetailResponseDto {
  @ApiProperty({ type: Object, nullable: true, description: 'TourAPI detailCommon2 원본' })
  common!: Record<string, unknown> | null;

  @ApiProperty({ type: Object, nullable: true, description: 'TourAPI detailIntro2 원본(유형별 필드 다름)' })
  intro!: Record<string, unknown> | null;

  @ApiProperty({ type: [String], description: '이미지 URL 목록' })
  images!: string[];

  @ApiProperty({ type: [PlaceRelatedDto], description: '주변 추천 장소' })
  related!: PlaceRelatedDto[];

  @ApiProperty({ type: [PlaceCourseRefDto], description: '이 장소가 포함된 TourAPI 추천 코스' })
  course!: PlaceCourseRefDto[];

  @ApiProperty({ required: false })
  degraded?: boolean;
}
