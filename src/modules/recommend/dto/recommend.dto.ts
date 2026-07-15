import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class RecommendQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() area?: number; // TourAPI areaCode (미지정 시 프로필 선호지역)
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
