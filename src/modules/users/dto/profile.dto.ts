import { IsArray, IsInt, IsOptional, IsString } from 'class-validator';

/** 온보딩/취향 프로필 (모두 선택 — 결정: 취향정보는 선택 동의) */
export class UpdateProfileDto {
  @IsOptional() @IsArray() @IsString({ each: true }) travelStyles?: string[];
  @IsOptional() @IsArray() @IsInt({ each: true }) wishAreas?: number[];
  @IsOptional() @IsString() companion?: string; // solo/friend/couple/family
  @IsOptional() @IsString() transport?: string; // walk/transit/car
  @IsOptional() @IsString() budget?: string; // low/normal/premium
  @IsOptional() @IsArray() @IsString({ each: true }) interests?: string[];
}
