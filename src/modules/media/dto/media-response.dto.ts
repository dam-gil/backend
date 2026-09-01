import { ApiProperty } from '@nestjs/swagger';

/**
 * 미디어 응답 스키마 — **문서 전용**. 런타임 검증·직렬화에는 쓰이지 않고(핸들러는 서비스 객체를
 * 그대로 반환한다) Swagger 노출만을 위해 실제 반환 키를 그대로 기술한다.
 * 필드·타입은 추정이 아니라 앱을 띄워 받은 실제 응답에서 확인한 것이다(2026-09-01).
 */
export class MediaUploadUrlResponseDto {
  @ApiProperty({ example: '1', description: '생성된 Media row id — 업로드 완료 통보(POST /media/{id}/complete)에 그대로 쓴다' })
  mediaId!: string;

  @ApiProperty({ example: 'media/1/1/original.jpg', description: 'S3 객체 키(원본). 서버가 정하며 클라이언트가 바꿀 수 없다' })
  storageKey!: string;

  @ApiProperty({ description: 'presigned PUT URL — 이 URL 로 파일 바이트를 직접 올린다(서버를 경유하지 않음)' })
  uploadUrl!: string;

  @ApiProperty({ example: 300, description: 'uploadUrl 유효시간(초)' })
  expiresIn!: number;
}

export class MediaCompleteResponseDto {
  @ApiProperty({ example: '1' }) mediaId!: string;

  @ApiProperty({
    example: 'encoding',
    description:
      '완료 통보가 수락되면 항상 encoding — 이후 처리는 비동기이므로 GET /media/{id} 로 폴링해 ready 를 확인한다. ' +
      '실제 업로드 바이트가 신고한 크기·형식과 다르면 여기서 200 이 아니라 400(FILE_TOO_LARGE·MIME_MISMATCH·FORMAT_MISMATCH)으로 거부되고 객체는 삭제된다.',
  })
  status!: string;
}

export class MediaDetailResponseDto {
  @ApiProperty({ example: '1' }) id!: string;

  @ApiProperty({ example: 'ready', description: 'pending | encoding | ready | failed' })
  status!: string;

  @ApiProperty({ nullable: true, example: 'image/jpeg' }) mime!: string | null;

  @ApiProperty({ nullable: true, description: '영상 길이(초). 사진이면 null' }) durationSec!: number | null;

  @ApiProperty({ nullable: true, type: Object, description: 'MP-BE-009 — 원본과 분리 저장된 crop 정보(자유 JSON). 없으면 null' })
  cropData!: Record<string, unknown> | null;

  @ApiProperty({ nullable: true, description: '원본 presigned GET URL. status 가 ready 가 아니면 null' })
  url!: string | null;

  @ApiProperty({ nullable: true, description: '썸네일 URL. 아직 생성 전이면 null' })
  thumbUrl!: string | null;

  @ApiProperty({ nullable: true, description: '상세용 파생 이미지 URL. 사진이고 ready 일 때만 존재' })
  detailUrl!: string | null;

  @ApiProperty({ nullable: true, description: '목록용 파생 이미지 URL. 사진이고 ready 일 때만 존재' })
  listUrl!: string | null;
}

export class MediaCropResponseDto {
  @ApiProperty({ example: '1' }) id!: string;

  @ApiProperty({ nullable: true, type: Object, description: '저장된 crop 정보(원본 storageKey 는 변경되지 않는다 — 재수정 가능)' })
  cropData!: Record<string, unknown> | null;
}
