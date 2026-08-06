import { MediaKind, TripStatus, Visibility } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsEnum, IsISO8601, IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateTripDto {
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsEnum(Visibility) visibility?: Visibility; // 기본 private (결정 D)
  // TR-DATA-002 흡수(P2) — 다이어리:지역 태깅. 존재하지 않는 regionId는 조용히 무시(canonical Region 시드 전엔 사실상 비활성).
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) regionIds?: string[];
}

export class UpdateTripDto {
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsEnum(Visibility) visibility?: Visibility;
}

// TR-BE-002 흡수(P2) — 다이어리 상태 전이
export class ChangeTripStatusDto {
  @IsEnum(TripStatus) status!: TripStatus;
}

export class AddTripItemDto {
  @IsEnum(MediaKind) kind!: MediaKind; // photo | video
  @IsISO8601() capturedAt!: string; // 정렬 기준(촬영 시각)
  @IsOptional() @IsNumber() lat?: number;
  @IsOptional() @IsNumber() lng?: number;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
