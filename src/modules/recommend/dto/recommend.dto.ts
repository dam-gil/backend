import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class RecommendQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() area?: number; // TourAPI areaCode (미지정 시 프로필 선호지역)
  // 소프트 온보딩 — 가입 시 스킵 가능한 여행 스타일 선택값을 저장 프로필 없이 그대로 전달(콤마구분, 예: styles=자연,역사).
  // profile.travelStyles 와 합쳐져 theme 신호로 들어감(둘 다 없으면 blank 취급 — §recommend.service isBlank).
  @IsOptional() @IsString() @MaxLength(200) styles?: string;
}

export class RecommendNowQueryDto {
  @Type(() => Number) @IsNumber() lat!: number;
  @Type(() => Number) @IsNumber() lng!: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(500) @Max(20000) radius?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) limit?: number;
}

// MAP-BE-014 흡수(P1) — 지도 행동 액션 추가. 기존 5종은 그대로 두고 뒤에 덧붙이기만 함(무회귀 —
// 기존 클라이언트가 보내던 값은 계속 유효). 지도 액션은 대문자 SNAKE 로 통일해 기존 소문자 5종과
// 눈으로 구분되게 했다(둘은 수집 시기·용도가 달라 나중에 집계에서 분리하기 쉬움).
export const MAP_BEHAVIOR_ACTIONS = [
  'MAP_ENTER',
  'MAP_SEARCH',
  'MAP_FILTER',
  'MAP_MARKER_CLICK',
  'PLACE_SAVE',
  'PLACE_UNSAVE',
  'PLACE_DETAIL_VIEW',
  'DIARY_IMPRESSION',
  'DIARY_CLICK',
  'ROUTE_REQUEST',
  'NAVIGATION_START', // MAP-BE-013 — 외부 안내 시작(자체 내비 미구현, 연결 시점 기록)
] as const;

export const BEHAVIOR_ACTIONS = ['view', 'save', 'like', 'watch', 'visit', ...MAP_BEHAVIOR_ACTIONS] as const;

export class CreateBehaviorDto {
  @IsIn(BEHAVIOR_ACTIONS) action!: (typeof BEHAVIOR_ACTIONS)[number];
  @IsOptional() @IsString() @MaxLength(64) contentId?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(10) weight?: number;
  // MAP-BE-014 — 지도 행동의 집계 축(전부 선택). 지도 외 액션에선 안 보내면 됨.
  @IsOptional() @IsString() @MaxLength(32) categoryCode?: string;
  @IsOptional() @Type(() => Number) @IsInt() regionId?: number;
}
