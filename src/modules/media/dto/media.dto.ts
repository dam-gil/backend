import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsPositive, ValidateIf } from 'class-validator';
import { ALLOWED_MIMES } from '../media.constants';

export class CreateUploadDto {
  /** TR-SRV-002: 화이트리스트 정확 일치(image/jpeg·png·webp, video/mp4·quicktime) */
  @IsIn(ALLOWED_MIMES, { message: `허용되지 않는 형식(허용: ${ALLOWED_MIMES.join(', ')})` })
  mime!: string;

  /** 클라이언트 신고값(참고용) — 실제 강제는 MediaService.complete() 의 S3 HEAD 검사 */
  @IsInt()
  @IsPositive()
  bytes!: number;

  // MP-BE-007 흡수(P3) — 생략하면 기존 그대로(trip_record, tripId 없음). 명시하면 sourceType/tripId
  // 둘 다 검증(gallery_upload면 tripId 필수+소유권 확인, MediaService.createUploadUrl() 참고).
  @IsOptional() @IsIn(['trip_record', 'gallery_upload']) sourceType?: 'trip_record' | 'gallery_upload';

  @ValidateIf((o) => o.sourceType === 'gallery_upload')
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  tripId?: number;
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
