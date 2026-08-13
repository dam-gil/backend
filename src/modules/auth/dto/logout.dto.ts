import { IsIn, IsOptional, IsString, ValidateIf } from 'class-validator';

// MP-BE-021 흡수(P5) — scope 생략 시 all_devices(기존 로그아웃과 동일 동작, 하위호환).
export class LogoutDto {
  @IsOptional() @IsIn(['current_device', 'all_devices']) scope?: 'current_device' | 'all_devices';

  // current_device일 때만 필수 — 어느 세션(row)인지 이 토큰으로 특정.
  @ValidateIf((o) => o.scope === 'current_device')
  @IsString()
  refreshToken?: string;
}
