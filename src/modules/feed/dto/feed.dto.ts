import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export class FeedQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() area?: number; // TourAPI areaCode 필터(공개 피드)
  @IsOptional() @IsIn(['recent']) sort?: string; // 현재 최신순만 (인기순은 B8 이후)
}
