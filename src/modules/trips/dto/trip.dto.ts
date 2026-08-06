import { MediaKind, TripStatus, Visibility } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEnum, IsISO8601, IsInt, IsNumber, IsOptional, IsPositive, IsString, MaxLength } from 'class-validator';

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
  // TR-DATA-004 흡수(P3) — 기존 presigned 플로우(POST /media/upload-url → .../complete)로 이미
  // 처리 완료(ready)된 Media를 이 기록에 연결. 새 업로드 경로 아님 — 기존 Media를 뒤늦게 배선만 함.
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() mediaId?: number;
}

// TR-BE-006 흡수(P4) — 촬영 위치 수정(사용자 직접 확정). placeContentId는 PlaceCache 참조 규약 그대로.
export class ConfirmItemLocationDto {
  @IsString() @MaxLength(64) placeContentId!: string;
}
