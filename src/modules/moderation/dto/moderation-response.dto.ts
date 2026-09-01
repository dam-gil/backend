import { ApiProperty } from '@nestjs/swagger';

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
