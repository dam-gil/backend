import { ApiProperty } from '@nestjs/swagger';

export class TokenPairDto {
  @ApiProperty({ description: 'JWT access 토큰(수명 짧음) — API 호출 시 Authorization: Bearer 로 사용' })
  access!: string;

  @ApiProperty({ description: 'JWT refresh 토큰(수명 김) — POST /auth/refresh 로 access 재발급' })
  refresh!: string;
}
