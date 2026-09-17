import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsPositive, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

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

// ── ④ 운영자 조치 (2026-09-17, 애플 재심사) ─────────────────────────────────
/**
 * 운영자 신고함 필터. status 를 안 주면 전체(처리 완료 포함) — 기본 운영 화면은 `?status=open`.
 * 페이지네이션은 리포 표준(page/pageSize, cap 50)을 그대로 따른다 — cursor 규약은 이 리포에 없다.
 */
export class ListReportsQueryDto {
  @IsOptional() @IsIn(REPORT_STATUSES) status?: ReportStatus;
  @IsOptional() @IsIn(REPORT_TARGET_TYPES) targetType?: ReportTargetType;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) pageSize?: number;
}

/**
 * 숨김/정지 조치 공통 입력. `reason` 은 운영 기록용 메모다.
 *
 * `reportId` 는 **선택**이다 — 숨김과 신고는 N:1(신고 5건 → 숨김 1회)이라 자동 전이시키면 어느 신고를
 * 닫을지 모호해진다. 그래서 운영자가 "이 신고 때문에 내린다"고 **명시했을 때만** 그 신고를 resolved 로
 * 전이시킨다(나머지 신고는 운영자가 신고함에서 개별 처리).
 */
export class ModerationActionDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() reportId?: number;
}
