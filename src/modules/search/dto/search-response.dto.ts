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

  @ApiProperty({
    nullable: true,
    description:
      '대표 이미지 URL(TourAPI firstimage, 없으면 firstimage2). 주간 festivals:sync 가 채운다. ' +
      'sync 는 eventStartDate=오늘 기준이라 이미 종료된 축제는 계속 null 이므로 프론트는 폴백 처리가 필요하다.',
  })
  imageUrl!: string | null;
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

export class UnifiedSearchResponseDto {
  @ApiProperty({ description: '검색어(공백 trim 후)' })
  query!: string;

  @ApiProperty({ enum: ['region', 'user'], description: '자동 분류된 검색 모드' })
  mode!: 'region' | 'user';

  @ApiPropertyOptional({ type: [Object], description: '지역 검색 결과(한글 쿼리일 때만)' })
  regions?: Record<string, unknown>[];

  @ApiPropertyOptional({ type: [Object], description: '축제/행사 검색 결과(한글 쿼리일 때만)' })
  festivals?: Record<string, unknown>[];

  @ApiPropertyOptional({ type: [Object], description: '공개 다이어리 결과(한글 쿼리일 때만, listPublic() 그대로)' })
  diaries?: Record<string, unknown>[];

  @ApiPropertyOptional({ type: [Object], description: '사용자 검색 결과(영문/숫자 쿼리일 때만)' })
  users?: Record<string, unknown>[];
}
