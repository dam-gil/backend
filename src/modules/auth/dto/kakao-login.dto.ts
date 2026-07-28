import { Type } from 'class-transformer';
import { IsOptional, IsString, ValidateNested } from 'class-validator';
import { AgreementsDto } from './signup.dto';

/** 카카오 액세스 토큰 기반 로그인/가입. 최초 가입 시에만 agreements 필요(기존 signup과 동일 정책). */
export class KakaoLoginDto {
  @IsString() accessToken!: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => AgreementsDto)
  agreements?: AgreementsDto;
}
