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

export const BEHAVIOR_ACTIONS = ['view', 'save', 'like', 'watch', 'visit'] as const;

export class CreateBehaviorDto {
  @IsIn(BEHAVIOR_ACTIONS) action!: (typeof BEHAVIOR_ACTIONS)[number];
  @IsOptional() @IsString() @MaxLength(64) contentId?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(10) weight?: number;
}
