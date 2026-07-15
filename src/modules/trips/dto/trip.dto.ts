import { MediaKind, Visibility } from '@prisma/client';
import { IsEnum, IsISO8601, IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateTripDto {
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsEnum(Visibility) visibility?: Visibility; // 기본 private (결정 D)
}

export class UpdateTripDto {
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsEnum(Visibility) visibility?: Visibility;
}

export class AddTripItemDto {
  @IsEnum(MediaKind) kind!: MediaKind; // photo | video
  @IsISO8601() capturedAt!: string; // 정렬 기준(촬영 시각)
  @IsOptional() @IsNumber() lat?: number;
  @IsOptional() @IsNumber() lng?: number;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
