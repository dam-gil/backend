import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { PROFILE_BIO_MAX_LENGTH, PROFILE_NAME_MAX_LENGTH, PROFILE_NAME_MIN_LENGTH, PROFILE_NAME_PATTERN, PROFILE_NAME_PATTERN_MESSAGE } from '../users.constants';

/** User 본체 수정(닉네임·소개 — UserProfile 이 아니라 User 모델 필드). */
export class UpdateMeDto {
  @IsOptional()
  @IsString()
  @Length(PROFILE_NAME_MIN_LENGTH, PROFILE_NAME_MAX_LENGTH, { message: `닉네임은 ${PROFILE_NAME_MIN_LENGTH}~${PROFILE_NAME_MAX_LENGTH}자여야 합니다.` })
  @Matches(PROFILE_NAME_PATTERN, { message: PROFILE_NAME_PATTERN_MESSAGE })
  nickname?: string;

  // MP-BE-001/002 흡수(P3) — 소개글, additive nullable(User.bio)
  @IsOptional()
  @IsString()
  @Length(0, PROFILE_BIO_MAX_LENGTH, { message: `소개글은 최대 ${PROFILE_BIO_MAX_LENGTH}자까지 입력할 수 있습니다.` })
  bio?: string;
}
