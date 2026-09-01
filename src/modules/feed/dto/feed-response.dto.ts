import { ApiProperty } from '@nestjs/swagger';

export class FeedItemDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: '2' }) userId!: string;
  @ApiProperty({ nullable: true }) authorNickname!: string | null;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true }) areaCode!: number | null;
  @ApiProperty({ nullable: true, example: null }) coverMediaId!: string | null;
  @ApiProperty({ example: 'public', description: 'private | public' }) visibility!: string;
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
