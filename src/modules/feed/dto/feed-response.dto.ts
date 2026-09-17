import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';

export class FeedItemDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: '2' }) userId!: string;
  @ApiProperty({ nullable: true }) authorNickname!: string | null;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true }) areaCode!: number | null;
  @ApiProperty({ nullable: true, example: null }) coverMediaId!: string | null;

  @ApiProperty({
    nullable: true,
    description: '표지 배경 사진 presigned URL(원본). 표지가 없거나 인코딩 미완이면 null',
  })
  coverUrl!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      '표지 꾸미기 결과 스냅샷의 presigned URL(list 480px 파생본) — 목록 카드가 합성 없이 바로 그린다. ' +
      '아직 스냅샷을 올리지 않은 다이어리면 null 이므로 coverUrl 로 폴백할 것.',
  })
  renderedCoverUrl!: string | null;
  @ApiProperty({ example: 'public', description: 'private | public' }) visibility!: string;
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: '운영자가 숨긴 시각(④). null 이면 정상. /feed/me 에서 "관리자 숨김" 배지용 — 공개 피드는 항상 null',
  })
  hiddenAt!: Date | null;
  @ApiProperty() likeCount!: number;
  @ApiProperty() commentCount!: number;
  @ApiProperty({ description: '조회한 사용자가 좋아요 눌렀는지' }) liked!: boolean;
  @ApiProperty() startedAt!: string;
  @ApiProperty({ nullable: true }) endedAt!: string | null;
  @ApiProperty({ nullable: true }) publishedAt!: string | null;
  @ApiProperty() createdAt!: string;
}

export class FeedResponseDto {
  @ApiProperty({ type: [FeedItemDto] })
  items!: FeedItemDto[];

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 20 })
  pageSize!: number;

  @ApiProperty({ description: '다음 페이지 존재 여부' })
  hasNext!: boolean;
}
