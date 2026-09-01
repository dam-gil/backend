import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export class FeedQueryDto {
  @ApiPropertyOptional({ description: '1부터 시작하는 페이지 번호' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ description: '페이지당 개수(최대 50). ⚠️ 다른 목록 API 의 pageSize 와 이름이 다르다' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
  @ApiPropertyOptional({ description: 'TourAPI 시도 코드로 필터(GET /meta/areas 의 code)' })
  @IsOptional() @Type(() => Number) @IsInt() area?: number; // TourAPI areaCode 필터(공개 피드)
  @ApiPropertyOptional({ description: "정렬. 현재 recent(최신순)만 지원한다" })
  @IsOptional() @IsIn(['recent']) sort?: string; // 현재 최신순만 (인기순은 B8 이후)
}
