import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Category, Mood } from '../../recommend/tag-rules';
import { Transport } from '../../recommend/course.config';
import { SIDO_SEED } from '../../regions/region-seed-data';

const MOODS: Mood[] = ['조용한', '북적이는', '로컬', '핫플', '인스타감성', '전통적', '자연친화'];
const CATEGORIES: Category[] = ['자연', '역사문화', '액티비티', '힐링'];
const TRANSPORTS: Transport[] = ['car', 'transit'];
// AI-SRV-004 — 존재하지 않는 areaCode 가 엔진까지 들어가서 조용히 빈 결과로 새지 않게 검증. 새 목록을
// 또 만들지 않고 COM-DATA-003 이 이미 시드해둔 실제 TourAPI 시도 코드(17개)를 그대로 재사용.
const VALID_AREA_CODES: number[] = SIDO_SEED.map((s) => s.areaCode);

export class CreateCourseDto {
  @Type(() => Number) @IsInt() @IsIn(VALID_AREA_CODES) area!: number; // TourAPI areaCode(존재하는 시도만)

  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsString({ each: true }) @MaxLength(20, { each: true }) theme?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsIn(MOODS, { each: true }) mood?: Mood[];
  @IsOptional() @IsArray() @ArrayMaxSize(4) @IsIn(CATEGORIES, { each: true }) category?: Category[];

  // 찜한 장소로 취급할 키워드(무드 파생용) — searchKeyword2 로 검색
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsString({ each: true }) @MaxLength(40, { each: true }) liked?: string[];
  // 점수 무관 필수 방문 장소(앵커) 키워드
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(40, { each: true }) mustInclude?: string[];
  // 시작 장소 키워드(선택) — 있으면 동선의 첫 앵커
  @IsOptional() @IsString() @MaxLength(40) start?: string;

  @IsOptional() @IsIn(TRANSPORTS) transport?: Transport; // 기본 car
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) days?: number; // 기본 1
}

export const COURSE_EVENT_TYPES = ['shown', 'saved', 'edited', 'place_removed'] as const;

export class CreateCourseEventDto {
  @IsIn(COURSE_EVENT_TYPES) type!: (typeof COURSE_EVENT_TYPES)[number];
  @IsOptional() payload?: Record<string, unknown>;
}
