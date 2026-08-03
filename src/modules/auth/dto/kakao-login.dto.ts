import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, ValidateNested } from 'class-validator';
import { AgreementsDto } from './signup.dto';

/** 카카오 액세스 토큰 기반 로그인/가입. 최초 가입 시에만 agreements 필요(기존 signup과 동일 정책). */
export class KakaoLoginDto {
  @IsString() accessToken!: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => AgreementsDto)
  agreements?: AgreementsDto;
}

// 쿼리스트링은 항상 문자열이라 "false" 도 Boolean("false")===true 로 오판됨 — 명시적 변환 필요.
const toBool = ({ value }: { value: unknown }) => (value === undefined ? undefined : value === true || value === 'true');

/**
 * GET /auth/kakao/login 용 — 신규가입 시 필요한 필수 약관 동의를 쿼리파라미터로 받음(리다이렉트 흐름엔
 * body 가 없어서). AgreementsDto 와 필드명 동일 — /auth/kakao/login?terms=true&privacy=true&age14=true
 * 콜백까지 state(Redis, AI-SRV-005)로 안전하게 들고 감. 기존 카카오 사용자(재로그인)는 파라미터 없이
 * /auth/kakao/login 만 방문하면 됨(기존 kakaoLogin 로직이 신규일 때만 동의를 검사하는 것과 동일).
 */
export class KakaoOAuthLoginQueryDto {
  @IsOptional() @Transform(toBool) @IsBoolean() terms?: boolean;
  @IsOptional() @Transform(toBool) @IsBoolean() privacy?: boolean;
  @IsOptional() @Transform(toBool) @IsBoolean() age14?: boolean;
  @IsOptional() @Transform(toBool) @IsBoolean() location?: boolean;
  @IsOptional() @Transform(toBool) @IsBoolean() marketing?: boolean;
  @IsOptional() @Transform(toBool) @IsBoolean() push?: boolean;
  @IsOptional() @Transform(toBool) @IsBoolean() taste?: boolean;
}
