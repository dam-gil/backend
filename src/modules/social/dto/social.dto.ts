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
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}
