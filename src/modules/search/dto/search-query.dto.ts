import { Transform, TransformFnParams, Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

function trimString({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

export class SearchQueryDto {
  @ApiPropertyOptional({ description: '검색어', maxLength: 100 })
  @Transform(trimString)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({
    description: 'canonical Region ID 정확히 일치 (q 없이도 사용 가능)',
  })
  @Transform(trimString)
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  regionId?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @ApiPropertyOptional({ description: '1부터 시작하는 페이지 번호', default: 1, minimum: 1 })
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  @ApiPropertyOptional({ description: '페이지당 개수', default: 20, minimum: 1, maximum: 50 })
  pageSize?: number;
}

export class UnifiedSearchQueryDto {
  @ApiProperty({ description: '검색어', maxLength: 100 })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  q!: string;
}

export class FestivalSearchQueryDto extends SearchQueryDto {
  @ApiPropertyOptional({ description: '법정 읍면동명 정확히 일치' })
  @Transform(trimString)
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  emdName?: string;
}
