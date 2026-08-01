import { IsOptional, IsString, Length } from 'class-validator';

/** User 본체 수정(닉네임 등 — UserProfile 이 아니라 User 모델 필드). */
export class UpdateMeDto {
  @IsOptional() @IsString() @Length(1, 40) nickname?: string;
}
