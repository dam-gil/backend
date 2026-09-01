import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class CreateCommentDto {
  @IsString() @IsNotEmpty() @MaxLength(1000) body!: string;
}

export class SavePlaceDto {
  @IsString() @IsNotEmpty() @MaxLength(64) contentId!: string;
}

/** 댓글 목록 페이지네이션 (오래된순) */
export class ListCommentsDto {
  @ApiPropertyOptional({ description: '1부터 시작하는 페이지 번호' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ description: '페이지당 개수(최대 100). ⚠️ 다른 목록 API 의 pageSize 와 이름이 다르다' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}
