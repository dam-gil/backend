import { ApiProperty } from '@nestjs/swagger';

export class UserProfileDto {
  @ApiProperty({ type: [String], example: ['자연', '역사문화'] })
  travelStyles!: string[];

  @ApiProperty({ type: [Number], example: [35, 39], description: 'TourAPI areaCode 목록' })
  wishAreas!: number[];

  @ApiProperty({ nullable: true, example: '친구' })
  companion!: string | null;

  @ApiProperty({ nullable: true, example: 'car' })
  transport!: string | null;

  @ApiProperty({ nullable: true, example: '보통' })
  budget!: string | null;

  @ApiProperty({ type: [String], example: ['카페', '사진'] })
  interests!: string[];

  @ApiProperty()
  updatedAt!: string;
}

export class MeResponseDto {
  @ApiProperty({ description: 'BigInt → 문자열로 직렬화됨', example: '1' })
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  nickname!: string;

  @ApiProperty({ nullable: true, description: 'MP-BE-001/002 — 마이페이지 소개글' })
  bio!: string | null;

  @ApiProperty({ example: 'local', description: 'local | kakao' })
  provider!: string;

  @ApiProperty({ example: 'active' })
  status!: string;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;

  @ApiProperty({ type: UserProfileDto, nullable: true, description: '온보딩 전이면 null' })
  profile!: UserProfileDto | null;
}

export class AgreementDto {
  @ApiProperty({ example: '1' })
  id!: string;

  @ApiProperty({ example: '1' })
  userId!: string;

  @ApiProperty({ example: 'marketing', description: 'terms|privacy|age14|location|marketing|push|taste' })
  docType!: string;

  @ApiProperty({ example: 'v1' })
  version!: string;

  @ApiProperty()
  agreed!: boolean;

  @ApiProperty()
  agreedAt!: string;
}

export class DeleteAccountPurgedDto {
  @ApiProperty() trips!: number;
  @ApiProperty() courses!: number;
  @ApiProperty() behaviorLogs!: number;
  @ApiProperty() s3Objects!: number;
  @ApiProperty() othersTripsLikeAdjusted!: number;
  @ApiProperty() othersTripsCommentAdjusted!: number;
}

export class DeleteAccountResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;

  @ApiProperty({ type: DeleteAccountPurgedDto })
  purged!: DeleteAccountPurgedDto;

  @ApiProperty({ example: { reports: 'reporterId 분리보관' } })
  retained!: Record<string, string>;
}
