import { IsIn, IsInt, IsPositive } from 'class-validator';
import { ALLOWED_MIMES } from '../media.constants';

export class CreateUploadDto {
  /** TR-SRV-002: 화이트리스트 정확 일치(image/jpeg·png·webp, video/mp4·quicktime) */
  @IsIn(ALLOWED_MIMES, { message: `허용되지 않는 형식(허용: ${ALLOWED_MIMES.join(', ')})` })
  mime!: string;

  /** 클라이언트 신고값(참고용) — 실제 강제는 MediaService.complete() 의 S3 HEAD 검사 */
  @IsInt()
  @IsPositive()
  bytes!: number;
}
