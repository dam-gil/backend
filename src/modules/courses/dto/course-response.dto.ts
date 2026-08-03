import { ApiProperty } from '@nestjs/swagger';

export class CourseItemDto {
  @ApiProperty() contentId!: string;
  @ApiProperty() title!: string;
  @ApiProperty() addr1!: string;
  @ApiProperty() image!: string;
  @ApiProperty() lat!: number;
  @ApiProperty() lng!: number;
  @ApiProperty({ description: '몇 일차(1부터)' }) day!: number;
  @ApiProperty({ description: '그 날 안에서의 방문 순서(1부터)' }) order!: number;
  @ApiProperty({ description: 'mustInclude/시작장소로 지정한 필수 방문지인지' }) pinned!: boolean;
  @ApiProperty({ description: '동선 레인(sight/culture/cafe/food 등)' }) lane!: string;
  @ApiProperty({ example: '자연' }) category!: string;
  @ApiProperty({ type: [String], example: ['조용한', '자연친화'] }) moods!: string[];
  @ApiProperty() score!: number;
  @ApiProperty({ type: Object, description: '점수 세부 항목별 기여도(디버깅/설명용)' }) parts!: Record<string, number>;
  @ApiProperty({ description: '이 장소가 선택된 이유(사람이 읽는 한국어 문장)' }) reason!: string;
}

export class CourseResultDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ description: 'TourAPI areaCode' }) targetArea!: number;
  @ApiProperty({ example: 'car', description: 'car | transit' }) transport!: string;
  @ApiProperty() days!: number;
  @ApiProperty({ type: [CourseItemDto] }) items!: CourseItemDto[];
  @ApiProperty({ required: false, description: '콜드스타트 안내·부분장애 저하 안내 등' }) notice?: string;
  @ApiProperty({ example: 'v1-nn-2opt', description: '이 코스를 만든 알고리즘 버전(A/B·재현용)' }) algoVersion!: string;
}

const JOB_STATES = ['waiting', 'active', 'delayed', 'waiting-children', 'prioritized', 'completed', 'failed'];

export class JobEnqueuedResponseDto {
  @ApiProperty({ description: '이 코스 생성 작업의 id — GET /courses/jobs/:jobId 로 상태 폴링' })
  jobId!: string;

  @ApiProperty({ enum: JOB_STATES, example: 'waiting' })
  state!: string;
}

export class JobStatusResponseDto {
  @ApiProperty()
  jobId!: string;

  @ApiProperty({ enum: JOB_STATES, description: 'completed/failed 가 아니면 아직 진행 중 — 잠시 후 다시 폴링' })
  state!: string;

  @ApiProperty({ type: CourseResultDto, required: false, description: 'state=completed 일 때만 포함' })
  result?: CourseResultDto;

  @ApiProperty({ required: false, description: 'state=failed 일 때만 포함(실패 사유)' })
  error?: string;
}

export class CourseListItemDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty() targetArea!: number;
  @ApiProperty() transport!: string;
  @ApiProperty() days!: number;
  @ApiProperty({ nullable: true }) notice!: string | null;
  @ApiProperty({ nullable: true }) algoVersion!: string | null;
  @ApiProperty() createdAt!: string;
}

export class CourseDetailDto extends CourseListItemDto {
  @ApiProperty({ example: '1' }) userId!: string;
  @ApiProperty({ type: [CourseItemDto] }) items!: CourseItemDto[];
}

export class LogCourseEventResponseDto {
  @ApiProperty({ example: true })
  logged!: boolean;
}
