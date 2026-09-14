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

export class SaveTripResponseDto {
  @ApiProperty({ example: true, description: '멱등 — 이미 저장돼 있어도 true' }) saved!: boolean;
  @ApiProperty({ example: '1' }) tripId!: string;
}

/** 저장 다이어리 1건. 공개 목록과 같은 화이트리스트 원칙 — 내부 필드는 안 내보낸다. */
export class SavedDiaryItemDto {
  @ApiProperty({ example: '1' }) tripId!: string;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true, description: '작성자 닉네임(조회 실패 시 null)' }) authorNickname!: string | null;
  @ApiProperty({ nullable: true, description: 'TourAPI 시도 코드' }) areaCode!: number | null;
  @ApiProperty({ nullable: true }) publishedAt!: string | null;
  @ApiProperty() likeCount!: number;
  @ApiProperty({ description: '이 다이어리를 저장한 사람 수' }) saveCount!: number;
  @ApiProperty({ nullable: true, description: '내가 저장한 시각 — 목록 정렬 기준' }) savedAt!: string | null;
}

/** 좋아요한 다이어리 1건. 저장 목록과 같은 화이트리스트 원칙 — 내부 필드는 안 내보낸다. */
export class LikedDiaryItemDto {
  @ApiProperty({ example: '1' }) tripId!: string;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true, description: '작성자 닉네임(조회 실패 시 null)' }) authorNickname!: string | null;
  @ApiProperty({ nullable: true, description: 'TourAPI 시도 코드' }) areaCode!: number | null;
  @ApiProperty({ nullable: true }) publishedAt!: string | null;
  @ApiProperty() likeCount!: number;
  @ApiProperty({ description: '이 다이어리를 저장한 사람 수' }) saveCount!: number;
  @ApiProperty({ description: '내가 좋아요를 누른 시각 — 목록 정렬 기준' }) likedAt!: string;
}

export class LikedDiaryListResponseDto {
  @ApiProperty({ type: [LikedDiaryItemDto], description: '좋아요 누른 순서(최근 우선)' }) items!: LikedDiaryItemDto[];
  @ApiProperty({ example: 1 }) page!: number;
  @ApiProperty({ example: 20 }) pageSize!: number;
  @ApiProperty({ description: '다음 페이지 존재 여부. total 은 내지 않는다 — 매 페이지 COUNT(*) 비용을 피한다' })
  hasNext!: boolean;
}

export class SavedDiaryListResponseDto {
  @ApiProperty({ type: [SavedDiaryItemDto], description: '저장한 순서(최근 저장 우선)' }) items!: SavedDiaryItemDto[];
  @ApiProperty({ example: 1 }) page!: number;
  @ApiProperty({ example: 20 }) pageSize!: number;
  @ApiProperty() hasNext!: boolean;
  @ApiProperty({ description: '공개 상태인 저장 다이어리 총 개수(비공개 전환분 제외)' }) total!: number;
}

