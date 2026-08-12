import { ApiProperty } from '@nestjs/swagger';

export class SettingsMenuItemDto {
  @ApiProperty({ example: 'guide', description: 'feedback | guide | terms | privacy_policy | logout | withdrawal' })
  key!: string;

  @ApiProperty({ required: false, nullable: true, example: 'guide' })
  documentType?: string | null;

  @ApiProperty({ required: false, nullable: true, description: '현재 적용 버전(문서 항목만, 미게시 상태면 null)' })
  version?: string | null;

  @ApiProperty({ required: false, nullable: true, description: '현재 적용 버전 URL(문서 항목만, 미게시 상태면 null)' })
  url?: string | null;
}

export class SettingsResponseDto {
  @ApiProperty({ type: [SettingsMenuItemDto] })
  menu!: SettingsMenuItemDto[];
}

export class ServiceDocumentDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: 'guide' }) documentType!: string;
  @ApiProperty() version!: string;
  @ApiProperty() url!: string;
  @ApiProperty() effectiveAt!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() createdAt!: string;
}

export class FeedbackResponseDto {
  @ApiProperty({ example: '1' }) feedbackId!: string;
  @ApiProperty() type!: string;
  @ApiProperty() createdAt!: string;
}
