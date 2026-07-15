import { IsInt, IsPositive, IsString, Matches, Max } from 'class-validator';

const MAX_BYTES = 100 * 1024 * 1024; // 100MB

export class CreateUploadDto {
  /** image/* 또는 video/* 만 허용 */
  @IsString()
  @Matches(/^(image|video)\/[a-z0-9.+-]+$/i, { message: 'mime 은 image/* 또는 video/* 여야 함' })
  mime!: string;

  @IsInt()
  @IsPositive()
  @Max(MAX_BYTES, { message: '파일 크기 한도 초과(100MB)' })
  bytes!: number;
}
