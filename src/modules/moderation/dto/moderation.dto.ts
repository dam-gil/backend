import { Type } from 'class-transformer';
// 피드백 유형은 Prisma enum(FeedbackType) 이 원본이다 — 값 집합을 손으로 또 적지 않고 그대로 쓴다.
import { FeedbackType } from '@prisma/client';

const FEEDBACK_TYPES = Object.values(FeedbackType) as [FeedbackType, ...FeedbackType[]];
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

/**
 * 문의 상태머신 (⑤', 2026-09-17): open → answered → closed.
 *
 * 이 컬럼은 그동안 **죽어 있었다** — 생성 시 'open' 이 박히고 읽거나 쓰는 코드가 한 줄도 없었다
 * (InquiryResponseDto 주석에만 'open | answered 등' 으로 의도가 남아 있었다).
 *
 * Report 와 다른 점: Report 는 resolved/rejected 가 종료지만, 문의는 **답변한 뒤에도 닫을 수 있어**
 * 한 단계가 더 있다. closed 는 "답변 없이 종결"(스팸·중복)에도 쓴다.
 * answered → answered 는 재답변(덮어쓰기)이라 멱등 허용 — 전이표가 아니라 reply 쪽에서 처리한다.
 */
export const INQUIRY_STATUSES = ['open', 'answered', 'closed'] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];
export const INQUIRY_TRANSITIONS: Record<InquiryStatus, InquiryStatus[]> = {
  open: ['answered', 'closed'],
  answered: ['closed'],
  closed: [],
};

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

// ── ⑤' 문의 운영자 답변 (2026-09-17) ───────────────────────────────────────
/** 운영자 문의함 필터. 기본 운영 화면은 `?status=open`(미답변). */
export class ListInquiriesQueryDto {
  @IsOptional() @IsIn(INQUIRY_STATUSES) status?: InquiryStatus;
  @IsOptional() @IsIn(INQUIRY_KINDS) kind?: InquiryKind;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) pageSize?: number;
}

/** 운영자 피드백함 필터. 피드백은 답변 루프가 없어 읽기 전용이다(사용자 조회 경로 자체가 없음). */
export class ListFeedbacksQueryDto {
  @IsOptional() @IsIn(FEEDBACK_TYPES) type?: FeedbackType;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) pageSize?: number;
}

/** 운영자 답변 본문. 재호출하면 덮어쓴다(멱등 — answered → answered 허용). */
export class ReplyInquiryDto {
  @IsString() @MinLength(1) @MaxLength(2000) reply!: string;
}

/** 무답변 종결(스팸·중복) 등 상태 직접 변경. reply 를 거치는 answered 전이와 별개. */
export class UpdateInquiryStatusDto {
  @IsIn(INQUIRY_STATUSES) status!: InquiryStatus;
}
