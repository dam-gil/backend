import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * 차단·신고·문의 응답 스키마 — **문서 전용**(런타임 검증·직렬화 미사용).
 * 필드·타입은 앱을 띄워 받은 실제 응답에서 확인한 것이다(2026-09-01).
 * BigInt id 는 전부 문자열로 직렬화된다.
 */
export class BlockCreatedResponseDto {
  @ApiProperty({ example: true, description: '멱등 — 이미 차단된 상대여도 true' })
  blocked!: boolean;

  @ApiProperty({ example: '2', description: '차단한 상대 사용자 id' })
  targetId!: string;
}

export class BlockItemDto {
  @ApiProperty({ example: '2' }) blockedId!: string;

  @ApiProperty({ nullable: true, description: '차단한 상대의 닉네임. 탈퇴 등으로 조회되지 않으면 null' })
  nickname!: string | null;

  @ApiProperty({ description: '차단한 시각' }) createdAt!: string;
}

export class ReportResponseDto {
  @ApiProperty({ example: '1' }) id!: string;

  @ApiProperty({ nullable: true, example: '1', description: '신고자 id. 신고자가 탈퇴하면 null(신고 기록 자체는 분리보관된다)' })
  reporterId!: string | null;

  @ApiProperty({ example: 'trip', description: 'trip | comment | user' })
  targetType!: string;

  @ApiProperty({ example: '10' }) targetId!: string;

  @ApiProperty({ example: 'spam' }) reason!: string;

  @ApiProperty({ nullable: true, description: '신고자가 적은 상세 사유' }) detail!: string | null;

  @ApiProperty({ example: 'open', description: 'open | reviewing | resolved | rejected' })
  status!: string;

  @ApiProperty() createdAt!: string;
}

export class ReportCreatedResponseDto extends ReportResponseDto {
  @ApiProperty({
    example: false,
    description:
      '같은 대상에 대한 내 미처리(open/reviewing) 신고가 이미 있으면 새로 만들지 않고 기존 신고를 그대로 반환하며 true 가 된다. ' +
      '이 경우에도 성공 응답이다(에러 아님).',
  })
  duplicated!: boolean;
}

export class InquiryResponseDto {
  @ApiProperty({ example: '1' }) id!: string;

  @ApiProperty({ nullable: true, example: '1', description: '문의자 id. 탈퇴하면 null' })
  userId!: string | null;

  @ApiProperty({ example: 'other', description: '문의 유형' }) kind!: string;

  @ApiProperty({ description: '문의 본문' }) body!: string;

  @ApiProperty({ example: 'open', description: 'open | answered 등 처리 상태' }) status!: string;

  @ApiProperty() createdAt!: string;
}

// ── ④ 운영자 조치 (2026-09-17, 애플 재심사) ─────────────────────────────────
export class AdminReportTargetDto {
  @ApiProperty({ example: 'trip', description: 'trip | comment | user' }) type!: string;
  @ApiProperty({ example: '42' }) id!: string;
  @ApiProperty({ description: '대상이 아직 있는지. false 면 작성자 탈퇴·본인 삭제로 이미 사라진 건 — 조치 없이 닫으면 된다' })
  exists!: boolean;
  @ApiPropertyOptional({ type: String, nullable: true, description: '대상 작성자 id(없으면 null)' }) authorId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: '발췌 — 다이어리는 제목, 댓글은 본문 200자, 사용자는 닉네임' })
  preview?: string | null;
  @ApiPropertyOptional({ description: '이미 운영자가 숨긴 상태인지(다이어리·댓글)' }) hidden?: boolean;
  @ApiPropertyOptional({ description: '작성자가 이미 지운 상태인지(다이어리·댓글)' }) removed?: boolean;
  @ApiPropertyOptional({ description: '이미 정지된 계정인지(사용자 신고)' }) suspended?: boolean;
}

export class AdminReporterDto {
  @ApiProperty({ example: '7' }) id!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) nickname?: string | null;
}

export class AdminReportItemDto {
  @ApiProperty({ example: '3' }) id!: string;
  @ApiProperty({ example: 'open', description: 'open | reviewing | resolved | rejected' }) status!: string;
  @ApiProperty({ example: 'abuse' }) reason!: string;
  @ApiPropertyOptional({ type: String, nullable: true, description: '신고자가 적은 상세(최대 1000자)' }) detail?: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiPropertyOptional({ type: AdminReporterDto, nullable: true, description: '신고자. 탈퇴했으면 null' })
  reporter?: AdminReporterDto | null;
  @ApiProperty({ type: AdminReportTargetDto }) target!: AdminReportTargetDto;
}

export class AdminReportListResponseDto {
  @ApiProperty({ type: [AdminReportItemDto] }) items!: AdminReportItemDto[];
  @ApiProperty({ example: 1 }) page!: number;
  @ApiProperty({ example: 20 }) pageSize!: number;
  @ApiProperty() hasNext!: boolean;
  @ApiProperty({ description: '전체 건수 — 운영 화면의 "미처리 N건" 표시에 쓴다' }) total!: number;
}

/** 숨김·정지 조치 공통 응답. 어떤 조치든 "지금 상태"를 그대로 돌려준다(멱등이라 재호출해도 같은 값). */
export class ModerationActionResponseDto {
  @ApiPropertyOptional({ example: '42', description: '다이어리 조치일 때' }) tripId?: string;
  @ApiPropertyOptional({ example: '9', description: '댓글 조치일 때' }) commentId?: string;
  @ApiPropertyOptional({ example: '26', description: '사용자 조치일 때' }) userId?: string;
  @ApiPropertyOptional({ description: '숨김 조치 결과(다이어리·댓글)' }) hidden?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true, description: '숨긴 시각. 해제했으면 null' }) hiddenAt?: Date | null;
  @ApiPropertyOptional({ description: '정지 조치 결과(사용자)' }) suspended?: boolean;
  @ApiPropertyOptional({ example: 'active', description: '조치 후 사용자 상태(사용자 조치일 때)' }) status?: string;
  @ApiPropertyOptional({ type: String, nullable: true, description: '운영 기록용 메모(요청에 준 값 그대로)' }) reason?: string | null;
}

// ── ⑤' 문의 운영자 답변 (2026-09-17) ─────────────────────────────────────────
/**
 * `GET /inquiries/me` 항목 — 기존 InquiryResponseDto 에 답변 2개를 더한 모양.
 * ⚠️ `repliedBy`(답변한 운영자 id)는 **의도적으로 없다** — 감사용으로 DB 에만 남긴다.
 */
export class MyInquiryDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ type: String, nullable: true, example: '1', description: '문의자 id. 탈퇴하면 null' })
  userId!: string | null;
  @ApiProperty({ example: 'other', description: '문의 유형' }) kind!: string;
  @ApiProperty({ description: '문의 본문' }) body!: string;
  @ApiProperty({ example: 'open', description: 'open | answered | closed' }) status!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: String, nullable: true, description: '운영자 답변. 미답변이면 null' })
  adminReply!: string | null;
  @ApiProperty({ type: String, nullable: true, description: '답변 시각. 미답변이면 null' })
  repliedAt!: Date | null;
}

export class AdminInquiryUserDto {
  @ApiProperty({ example: '7' }) id!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) nickname?: string | null;
}

export class AdminInquiryItemDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: 'error' }) kind!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ example: 'open', description: 'open | answered | closed' }) status!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: String, nullable: true }) adminReply!: string | null;
  @ApiProperty({ type: String, nullable: true }) repliedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true, description: '답변한 운영자 id(운영자 화면에만 노출)' })
  repliedBy!: string | null;
  @ApiProperty({
    type: AdminInquiryUserDto,
    nullable: true,
    description: '문의자. 탈퇴했으면 null — 답변해도 볼 사람이 없다는 뜻이다',
  })
  user!: AdminInquiryUserDto | null;
}

export class AdminInquiryListResponseDto {
  @ApiProperty({ type: [AdminInquiryItemDto] }) items!: AdminInquiryItemDto[];
  @ApiProperty({ example: 1 }) page!: number;
  @ApiProperty({ example: 20 }) pageSize!: number;
  @ApiProperty() hasNext!: boolean;
  @ApiProperty({ description: '전체 건수 — "미답변 N건" 표시에 쓴다' }) total!: number;
}

export class InquiryReplyResponseDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: 'answered' }) status!: string;
  @ApiProperty({ type: String, nullable: true }) adminReply!: string | null;
  @ApiProperty({ type: String, nullable: true }) repliedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) repliedBy!: string | null;
}

export class InquiryStatusResponseDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: 'closed' }) status!: string;
}

export class AdminFeedbackItemDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: 'bug_report', description: 'service_opinion | feature_request | bug_report | other' })
  type!: string;
  @ApiProperty() content!: string;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({ type: AdminInquiryUserDto, description: '작성자. 탈퇴 시 피드백 행 자체가 삭제돼 null 이 안 나온다' })
  user!: AdminInquiryUserDto;
}

export class AdminFeedbackListResponseDto {
  @ApiProperty({ type: [AdminFeedbackItemDto] }) items!: AdminFeedbackItemDto[];
  @ApiProperty({ example: 1 }) page!: number;
  @ApiProperty({ example: 20 }) pageSize!: number;
  @ApiProperty() hasNext!: boolean;
  @ApiProperty() total!: number;
}
