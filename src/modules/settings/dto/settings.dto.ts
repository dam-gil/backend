import { FeedbackType, ServiceDocumentType } from '@prisma/client';
import { IsEnum, IsISO8601, IsString, Length } from 'class-validator';

const FEEDBACK_CONTENT_MAX_LENGTH = 2000;

// MP-BE-019 흡수(P6) — 유형/내용 서버검증. 반복 제출 제한은 @Throttle(컨트롤러)이 담당.
export class CreateFeedbackDto {
  @IsEnum(FeedbackType, { message: '피드백 유형이 올바르지 않습니다.' })
  type!: FeedbackType;

  @IsString()
  @Length(1, FEEDBACK_CONTENT_MAX_LENGTH, { message: `피드백 내용은 1~${FEEDBACK_CONTENT_MAX_LENGTH}자여야 합니다.` })
  content!: string;
}

// MP-BE-020 흡수(P6) — 관리자 전용 새 버전 게시(AdminGuard). 기존 활성 버전은 서비스에서 트랜잭션으로 비활성화.
export class PublishDocumentDto {
  @IsEnum(ServiceDocumentType) documentType!: ServiceDocumentType;
  @IsString() @Length(1, 50) version!: string;
  @IsString() @Length(1, 2000) url!: string;
  @IsISO8601() effectiveAt!: string;
}
