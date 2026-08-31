import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RegionSearchItemDto {
  @ApiProperty({ enum: ['region', 'emd'] })
  kind!: 'region' | 'emd';

  @ApiProperty()
  regionId!: string;

  @ApiProperty({ enum: ['sido', 'sgg', 'emd'] })
  level!: 'sido' | 'sgg' | 'emd';

  @ApiProperty()
  name!: string;

  @ApiProperty()
  sidoName!: string;

  @ApiPropertyOptional()
  sggName?: string;

  @ApiPropertyOptional()
  emdName?: string;
}

export class FestivalSearchItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  externalId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ nullable: true })
  address!: string | null;

  @ApiProperty({ nullable: true })
  regionId!: string | null;

  @ApiProperty({ nullable: true })
  regionName!: string | null;

  @ApiProperty({ nullable: true })
  sidoName!: string | null;

  @ApiProperty({ nullable: true })
  emdName!: string | null;

  @ApiProperty({ nullable: true })
  riName!: string | null;

  @ApiProperty({ nullable: true })
  lat!: number | null;

  @ApiProperty({ nullable: true })
  lng!: number | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  eventStartDate!: Date | null;

  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  eventEndDate!: Date | null;
}

export class UserSearchItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  nickname!: string;

  @ApiProperty({ nullable: true })
  bio!: string | null;
}

export class DiarySearchItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  authorId!: string;

  @ApiProperty({ nullable: true })
  authorNickname!: string | null;

  @ApiProperty({ nullable: true })
  coverUrl!: string | null;

  @ApiProperty()
  likeCount!: number;

  @ApiProperty()
  commentCount!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  publishedAt!: Date;

  @ApiProperty({ type: [String] })
  regionIds!: string[];
}

export class SearchResponseDto {
  @ApiProperty()
  query!: string;

  @ApiProperty()
  page!: number;

  @ApiProperty()
  pageSize!: number;

  @ApiProperty()
  total!: number;

  @ApiProperty()
  hasNext!: boolean;
}

export class RegionSearchResponseDto extends SearchResponseDto {
  @ApiProperty({ type: [RegionSearchItemDto] })
  items!: RegionSearchItemDto[];
}

export class RegionFilterChildDto {
  @ApiProperty({ description: 'canonical Region ID', example: 'sgg:1_1' })
  id!: string;

  @ApiProperty({ description: '시·군·구 이름', example: '강남구' })
  name!: string;
}

export class RegionFilterSidoDto {
  @ApiProperty({ description: 'canonical Region ID', example: 'sido:1' })
  id!: string;

  @ApiProperty({ description: '시·도 이름', example: '서울' })
  name!: string;

  @ApiProperty({
    type: [RegionFilterChildDto],
    description: '하위 시·군·구 목록(가나다순)'
  })
  children!: RegionFilterChildDto[];
}

export class RegionFilterResponseDto {
  @ApiProperty({
    type: [RegionFilterSidoDto],
    description: '시·도별 지역 필터 트리(시·도는 TourAPI areaCode 순서)' 
  })
  items!: RegionFilterSidoDto[];
}

export class FestivalSearchResponseDto extends SearchResponseDto {
  @ApiProperty({ type: [FestivalSearchItemDto] })
  items!: FestivalSearchItemDto[];
}

export class UserSearchResponseDto extends SearchResponseDto {
  @ApiProperty({ type: [UserSearchItemDto] })
  items!: UserSearchItemDto[];
}

export class DiarySearchResponseDto extends SearchResponseDto {
  @ApiProperty({ type: [DiarySearchItemDto] })
  items!: DiarySearchItemDto[];
}
