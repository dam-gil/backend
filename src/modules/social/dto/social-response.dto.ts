import { ApiProperty } from '@nestjs/swagger';

export class ToggleLikeResponseDto {
  @ApiProperty({ description: '이 호출 이후 좋아요 상태(껐다/켰다 토글 결과)' })
  liked!: boolean;

  @ApiProperty({ description: '갱신된 여행의 총 좋아요 수' })
  likeCount!: number;
}

export class CommentDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: '1' }) tripId!: string;
  @ApiProperty({ nullable: true, example: '1' }) userId!: string | null;
  @ApiProperty() body!: string;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ nullable: true }) deletedAt!: string | null;
  @ApiProperty({ nullable: true, description: '작성자 닉네임(조인)' }) authorNickname!: string | null;
}

export class CommentsListResponseDto {
  @ApiProperty({ type: [CommentDto] })
  items!: CommentDto[];

  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 30 })
  pageSize!: number;

  @ApiProperty()
  hasNext!: boolean;
}

export class SavePlaceResponseDto {
  @ApiProperty({ example: true })
  saved!: boolean;

  @ApiProperty()
  contentId!: string;
}

export class PlaceCacheSummaryDto {
  @ApiProperty() contentId!: string;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true }) addr1!: string | null;
  @ApiProperty({ nullable: true }) firstImage!: string | null;
  @ApiProperty({ nullable: true }) lat!: number | null;
  @ApiProperty({ nullable: true }) lng!: number | null;
  @ApiProperty({ nullable: true }) contentTypeId!: string | null;
  @ApiProperty({
   nullable: true,
   example: 'attraction',
   description:
     '정규화 장소 유형: attraction/culture/activity/shopping/food/cafe/lodging/event',
})
placeType!: string | null;
}

export class SavedPlaceItemDto {
  @ApiProperty({ example: '1' }) userId!: string;
  @ApiProperty() contentId!: string;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ type: PlaceCacheSummaryDto, nullable: true, description: 'place_cache 에 아직 없으면 null' })
  place!: PlaceCacheSummaryDto | null;
}
