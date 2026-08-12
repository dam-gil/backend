import { IsIn, IsInt, IsNumber, IsPositive } from 'class-validator';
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

// MP-BE-009 흡수(P1) — 원본(storageKey)과 분리 저장되는 crop. 원본은 이 요청으로 절대 변경 안 됨.
export class SetMediaCropDto {
  @IsNumber() x!: number;
  @IsNumber() y!: number;
  @IsNumber() width!: number;
  @IsNumber() height!: number;
  @IsNumber() scale!: number;
  @IsNumber() rotation!: number;
}
