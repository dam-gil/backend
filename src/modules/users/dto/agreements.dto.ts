import { IsBoolean, IsOptional } from 'class-validator';

/** 동의 변경(PATCH) — 전부 선택(부분 변경). 필수 약관(terms/privacy/age14) 철회는 서비스에서 거부. */
export class UpdateAgreementsDto {
  @IsOptional() @IsBoolean() terms?: boolean;
  @IsOptional() @IsBoolean() privacy?: boolean;
  @IsOptional() @IsBoolean() age14?: boolean;

  @IsOptional() @IsBoolean() location?: boolean;
  @IsOptional() @IsBoolean() marketing?: boolean;
  @IsOptional() @IsBoolean() push?: boolean;
  @IsOptional() @IsBoolean() taste?: boolean;
}
