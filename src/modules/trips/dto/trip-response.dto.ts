import { ApiProperty } from '@nestjs/swagger';

export class TripDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: '1' }) userId!: string;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty() startedAt!: string;
  @ApiProperty({ nullable: true }) endedAt!: string | null;
  @ApiProperty({ example: 'private', description: 'private | public' }) visibility!: string;
  @ApiProperty({ nullable: true }) areaCode!: number | null;
  @ApiProperty({ nullable: true, example: null }) coverMediaId!: string | null;
  @ApiProperty({ nullable: true }) publishedAt!: string | null;
  @ApiProperty() likeCount!: number;
  @ApiProperty() commentCount!: number;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ example: 'recording', description: 'recording | editing | completed' }) status!: string;
  @ApiProperty({ nullable: true, description: '여행 기간(날짜만) — startedAt(액션 타임스탬프)과 별개' }) startDate!: string | null;
  @ApiProperty({ nullable: true }) endDate!: string | null;
}

export class TripItemDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: '1' }) tripId!: string;
  @ApiProperty({ example: 'photo', description: 'photo | video' }) kind!: string;
  @ApiProperty() capturedAt!: string;
  @ApiProperty({ nullable: true }) lat!: number | null;
  @ApiProperty({ nullable: true }) lng!: number | null;
  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ nullable: true, description: '좌표 기반 자동 매칭된 PlaceCache contentId(TR-BE-005)' }) placeContentId!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ description: '수동 재정렬용 순번(TR-DATA-003) — capturedAt과 별개' }) order!: number;
  @ApiProperty({ nullable: true, description: 'TR-DATA-004 — 연결된 Media id(기존 /media/upload-url 플로우로 ready 처리된 것만)' }) mediaId!: string | null;
  @ApiProperty({ nullable: true, description: 'TR-BE-006 — 사용자가 직접 확정한 장소(placeContentId=자동매칭과 별개)' }) confirmedPlaceContentId!: string | null;
  @ApiProperty({ description: 'TR-BE-006 — 사용자가 위치를 직접 수정했는지' }) isManuallyEdited!: boolean;
}

export class TripTimelineResponseDto extends TripDto {
  @ApiProperty({ type: [TripItemDto] })
  items!: TripItemDto[];
  @ApiProperty({ type: [String], description: 'TR-DATA-002 — 이 여행에 태그된 canonical Region id 목록' })
  regionIds!: string[];
}

export class MatchedPlaceDto {
  @ApiProperty() contentId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ description: '기록 좌표로부터의 거리(m)' }) dist!: string;
}

export class AddTripItemResponseDto extends TripItemDto {
  @ApiProperty({ type: MatchedPlaceDto, nullable: true, description: 'lat/lng 로 300m 내 자동 매칭된 장소(PlaceCache 기준, 없으면 null)' })
  matchedPlace!: MatchedPlaceDto | null;
}
