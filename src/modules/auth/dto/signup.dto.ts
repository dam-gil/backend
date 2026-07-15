import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  Length,
  MinLength,
  ValidateNested,
} from 'class-validator';

/** 약관 동의 (필수: terms/privacy/age14 는 true 여야 가입 가능 — 서비스에서 검증) */
export class AgreementsDto {
  @IsBoolean() terms!: boolean; // 서비스 이용약관
  @IsBoolean() privacy!: boolean; // 개인정보 수집·이용
  @IsBoolean() age14!: boolean; // 만 14세 이상

  @IsOptional() @IsBoolean() location?: boolean;
  @IsOptional() @IsBoolean() marketing?: boolean;
  @IsOptional() @IsBoolean() push?: boolean;
  @IsOptional() @IsBoolean() taste?: boolean;
}

export class SignupDto {
  @IsEmail() email!: string;
  @IsString() @MinLength(8) password!: string;
  @IsString() @Length(1, 40) nickname!: string;

  @ValidateNested()
  @Type(() => AgreementsDto)
  agreements!: AgreementsDto;
}
