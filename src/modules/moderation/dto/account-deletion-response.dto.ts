import { ApiProperty } from '@nestjs/swagger';

// MP-BE-022 흡수(P4) — 미리보기(실제 삭제 없음)
export class AccountDeletionPreviewDto {
  @ApiProperty({ example: false, description: '항상 false — 미리보기는 실제 삭제를 수행하지 않음' })
  deleted!: boolean;

  @ApiProperty({ type: Object, description: '삭제될 항목 개수 요약' })
  willDelete!: Record<string, number>;

  @ApiProperty({ type: [String] })
  willAnonymize!: string[];

  @ApiProperty({ type: Object })
  willRetain!: Record<string, string>;
}

// MP-BE-024 흡수(P4) — 삭제 작업 상태(진행/재시도 조회 공용)
export class AccountDeletionJobDto {
  @ApiProperty({ example: '1' }) jobId!: string;
  @ApiProperty({ example: 'processing', description: 'processing | completed | failed' }) status!: string;
  @ApiProperty({ type: Object, description: '{ profile: {status,error?}, diary: {...}, diary_editor: {...}, media: {...}, behavior_data: {...}, misc: {...} }' })
  targets!: Record<string, { status: string; error?: string }>;
  @ApiProperty() retryCount!: number;
  @ApiProperty() requestedAt!: string;
  @ApiProperty({ nullable: true }) completedAt!: string | null;
}
