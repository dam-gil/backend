import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  Length,
  Matches,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PROFILE_NAME_MAX_LENGTH, PROFILE_NAME_MIN_LENGTH, PROFILE_NAME_PATTERN, PROFILE_NAME_PATTERN_MESSAGE } from '../../users/users.constants';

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
  // MP-BE-002 흡수(P3) — updateMe()와 동일 규칙(가입/수정 시점 이름 규칙 정합)
  @IsString()
  @Length(PROFILE_NAME_MIN_LENGTH, PROFILE_NAME_MAX_LENGTH, { message: `닉네임은 ${PROFILE_NAME_MIN_LENGTH}~${PROFILE_NAME_MAX_LENGTH}자여야 합니다.` })
  @Matches(PROFILE_NAME_PATTERN, { message: PROFILE_NAME_PATTERN_MESSAGE })
  nickname!: string;

  @ValidateNested()
  @Type(() => AgreementsDto)
  agreements!: AgreementsDto;
}
