import { ApiProperty } from '@nestjs/swagger';

export class RecommendCardDto {
  @ApiProperty() contentId!: string;
  @ApiProperty() contentTypeId!: string;
  @ApiProperty() title!: string;
  @ApiProperty() addr1!: string;
  @ApiProperty({ nullable: true }) areaCode!: number | null;
  @ApiProperty({ nullable: true }) mapx!: number | null;
  @ApiProperty({ nullable: true }) mapy!: number | null;
  @ApiProperty() image!: string;
  @ApiProperty({ required: false, description: '중심좌표로부터의 거리(m) — recommend/now 등 좌표 기반일 때만' })
  dist?: number;
  @ApiProperty({ type: [String], description: '축(자연/역사문화/액티비티/힐링 등) 태그' }) theme!: string[];
  @ApiProperty({ description: '동선 레인(sight/culture/cafe/food 등)' }) lane!: string;
  @ApiProperty({ description: '취향 매칭 점수(0~1)' }) score!: number;
  @ApiProperty({ description: '추천 이유(사람이 읽는 한국어 문장)' }) reason!: string;
}

export class RecommendResponseDto {
  @ApiProperty({ type: Object, description: '{season, targetAreas, profileUsed?, blankFallback?} — 추천이 어떤 맥락으로 계산됐는지' })
  context!: Record<string, unknown>;

  @ApiProperty() count!: number;

  @ApiProperty({ type: [RecommendCardDto] })
  items!: RecommendCardDto[];

  @ApiProperty({ required: false, description: 'TourAPI/카카오 부분 장애 등으로 저하됐을 때만 포함' })
  notice?: string;
}

export class FestivalCardDto {
  @ApiProperty() contentId!: string;
  @ApiProperty() title!: string;
  @ApiProperty() addr1!: string;
  @ApiProperty() image!: string;
  @ApiProperty({ nullable: true }) eventStartDate!: string | null;
  @ApiProperty({ nullable: true }) eventEndDate!: string | null;
}

export class RecommendNowResponseDto extends RecommendResponseDto {
  @ApiProperty({ type: [FestivalCardDto], description: '현재 위치 근처 오늘 기준 축제(최대 3개)' })
  festivals!: FestivalCardDto[];
}

export class LogBehaviorResponseDto {
  @ApiProperty({ example: true })
  logged!: boolean;
}
