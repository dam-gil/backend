import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsPositive, IsString, MaxLength, MinLength } from 'class-validator';

// ── 상수 (앱스토어 게이트 · 03_PRIVACY_SECURITY §5-2) ──────────────
export const REPORT_TARGET_TYPES = ['trip', 'comment', 'user'] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

/** 신고 사유 (§5-2): 부적절/개인정보노출/저작권/욕설비방/허위장소/광고성/기타 */
export const REPORT_REASONS = ['inappropriate', 'privacy', 'copyright', 'abuse', 'false_place', 'spam', 'etc'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** 신고 상태머신: open → reviewing → resolved | rejected (resolved/rejected 는 종료) */
export const REPORT_STATUSES = ['open', 'reviewing', 'resolved', 'rejected'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
export const REPORT_TRANSITIONS: Record<ReportStatus, ReportStatus[]> = {
  open: ['reviewing', 'resolved', 'rejected'],
  reviewing: ['resolved', 'rejected'],
  resolved: [],
  rejected: [],
};

/** 문의 종류 (§6): 오류/계정/개인정보/위치/신고내역/기타 */
export const INQUIRY_KINDS = ['error', 'account', 'privacy', 'location', 'report', 'etc'] as const;
export type InquiryKind = (typeof INQUIRY_KINDS)[number];

// ── DTO ───────────────────────────────────────────────────────────
export class CreateBlockDto {
  @Type(() => Number) @IsInt() @IsPositive() userId!: number; // 차단할 대상 사용자 id
}

export class CreateReportDto {
  @IsIn(REPORT_TARGET_TYPES) targetType!: ReportTargetType;
  @Type(() => Number) @IsInt() @IsPositive() targetId!: number;
  @IsIn(REPORT_REASONS) reason!: ReportReason;
  @IsOptional() @IsString() @MaxLength(1000) detail?: string;
}

export class UpdateReportStatusDto {
  @IsIn(REPORT_STATUSES) status!: ReportStatus;
}

export class CreateInquiryDto {
  @IsIn(INQUIRY_KINDS) kind!: InquiryKind;
  @IsString() @MinLength(1) @MaxLength(2000) body!: string;
}
