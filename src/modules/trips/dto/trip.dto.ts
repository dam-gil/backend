import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MediaKind, TripStatus, Visibility } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsISO8601,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  Matches,
  Min,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class CreateTripDto {
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsEnum(Visibility) visibility?: Visibility; // 기본 private (결정 D)
  // TR-DATA-002 흡수(P2) — 다이어리:지역 태깅. 존재하지 않는 regionId는 조용히 무시(canonical Region 시드 전엔 사실상 비활성).
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) regionIds?: string[];
  // TR-DATA-001 흡수(P5 배선) — 일자별 코스(TR-BE-012) day_number 계산에 필요. 안 주면 그 기능만 스킵(다른 CRUD는 그대로 동작).
  @IsOptional() @IsISO8601() startDate?: string;
  @IsOptional() @IsISO8601() endDate?: string;
}

export class UpdateTripDto {
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsEnum(Visibility) visibility?: Visibility;
}

// TR-BE-002 흡수(P2) — 다이어리 상태 전이
export class ChangeTripStatusDto {
  @IsEnum(TripStatus) status!: TripStatus;
}

export class AddTripItemDto {
  @IsEnum(MediaKind) kind!: MediaKind; // photo | video
  @IsISO8601() capturedAt!: string; // 정렬 기준(촬영 시각)
  @IsOptional() @IsNumber() lat?: number;
  @IsOptional() @IsNumber() lng?: number;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
  // TR-DATA-004 흡수(P3) — 기존 presigned 플로우(POST /media/upload-url → .../complete)로 이미
  // 처리 완료(ready)된 Media를 이 기록에 연결. 새 업로드 경로 아님 — 기존 Media를 뒤늦게 배선만 함.
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() mediaId?: number;
  // TR-BE-014 흡수(P6) — 재시도 중복 기록 방지용 dedup 키(클라이언트가 생성, 예: UUID). 필수 아님.
  @IsOptional() @IsString() @MaxLength(100) clientKey?: string;
}

// TR-BE-006 흡수(P4) — 촬영 위치 수정(사용자 직접 확정). placeContentId는 PlaceCache 참조 규약 그대로.
export class ConfirmItemLocationDto {
  @IsString() @MaxLength(64) placeContentId!: string;
}

// TR-BE-010 흡수(P5) — 표지 편집. coverMediaId는 기존 필드(Trip.coverMediaId) 재사용.
export class SetTripCoverDto {
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() coverMediaId?: number;
  /**
   * 표지 꾸미기 결과를 프론트가 스냅샷(react-native-view-shot 등)으로 올린 평탄화 이미지의 Media id.
   * coverMediaId(배경 원본)와 겸하지 않는다 — 겸하면 편집기가 합성 결과 위에 스티커를 또 얹는다.
   * ⚠️ UpdateTripDto 가 아니라 여기에 두는 이유: 전역 ValidationPipe({whitelist:true}) 가 DTO 에
   * 없는 필드를 200 을 주면서 조용히 버리므로(2026-09-13 startDate 사례), 표지 전용 DTO 에 명시한다.
   */
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() renderedCoverMediaId?: number;
  @IsOptional() @IsString() @MaxLength(50) titleFont?: string;
  @IsOptional() @IsObject() stickerLayout?: Record<string, unknown>;
}

// TR-BE-011 흡수(P5) — 장소별 꾸미기(원본 미디어와 분리 저장).
export class SetItemDecorationDto {
  @IsOptional() @IsString() @MaxLength(500) textContent?: string;
  @IsOptional() @IsString() @MaxLength(50) font?: string;
  @IsOptional() @IsObject() stickerLayout?: Record<string, unknown>;
}

// TR-BE-012 흡수(P5) — 일자별 코스 조회 쿼리
export class GetDailyCourseQueryDto {
  @ApiPropertyOptional({ description: '특정 일자만 조회(1부터). 미지정 시 전체 일자를 dayNumber 키로 묶어 반환' })
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() day?: number;
}

// MP-BE-008 흡수(P1) — 일자별 편집 캔버스 객체(확장 가능 스키마). objectType 별로 필요한 필드만 채움.
// TripItemDecoration(legacy, 기록 1개 단위)과는 별개 — DiaryEditorState.editorState.objects[] 형태.
export class EditorObjectDto {
  @IsString() @MaxLength(100) objectId!: string;
  @IsIn(['TEXT', 'STICKER', 'IMAGE']) objectType!: 'TEXT' | 'STICKER' | 'IMAGE';
  @IsNumber() x!: number;
  @IsNumber() y!: number;
  @IsNumber() width!: number;
  @IsNumber() height!: number;
  @IsNumber() rotation!: number;
  @IsInt() layer!: number;

  // TEXT
  @ValidateIf((o) => o.objectType === 'TEXT') @IsString() @MaxLength(500) text?: string;
  @ValidateIf((o) => o.objectType === 'TEXT') @IsString() @MaxLength(50) fontFamily?: string;
  @ValidateIf((o) => o.objectType === 'TEXT') @IsNumber() fontSize?: number;
  @ValidateIf((o) => o.objectType === 'TEXT') @IsIn(['left', 'center', 'right']) align?: 'left' | 'center' | 'right';

  // STICKER
  @ValidateIf((o) => o.objectType === 'STICKER') @IsString() @MaxLength(100) stickerId?: string;

  // IMAGE — crop은 여기 없음(Media.cropData 참조, MP-BE-009 흡수 판단)
  @ValidateIf((o) => o.objectType === 'IMAGE') @IsString() @MaxLength(100) mediaId?: string;
}

export class EditorStateDto {
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => EditorObjectDto) objects!: EditorObjectDto[];
}

// MP-BE-006/017 흡수(P1) — 자동저장. revision은 클라가 마지막으로 읽은 값(신규 저장이면 0).
// 실제 동시성 방어는 서비스의 updateMany({where:{id,revision}}) CAS — 이 revision 필드는 그
// 비교값을 클라가 실어보내는 용도(사전 비교는 빠른실패용일 뿐, 최종 방어는 DB 레벨 CAS).
export class AutosaveEditorStateDto {
  @Type(() => Number) @IsInt() @IsPositive() dayNumber!: number;
  @Type(() => Number) @IsInt() @Min(0) revision!: number;
  @ValidateNested() @Type(() => EditorStateDto) editorState!: EditorStateDto;
}

// TR-BE-013 흡수(P6) — 공개 여행 목록 조회 쿼리(비인증)
export class ListPublicTripsQueryDto {
  @ApiPropertyOptional({ description: 'canonical Region id 로 필터' })
  @IsOptional() @IsString() @MaxLength(64) regionId?: string;

  /**
   * 특정 사용자의 공개 다이어리만. 별도 라우트를 만드는 대신 여기에 필터를 얹는 이유는,
   * 공개 판정(완성·공개·미삭제·게시됨)을 두 벌로 복사하지 않기 위해서다 — 조건이 갈리면
   * 한쪽만 고쳐지고 누출이 재발한다(2026-09-07 status 누출이 정확히 그 사례).
   */
  @ApiPropertyOptional({ description: '작성자 id — 그 사용자의 공개·완성 다이어리만 조회' })
  @IsOptional() @Matches(/^\d+$/, { message: 'userId 는 숫자여야 합니다.' }) userId?: string;
  @ApiPropertyOptional({ description: '1부터 시작하는 페이지 번호(기본 1)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ description: '페이지당 개수(기본 20, 최대 50)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) pageSize?: number;
}

// MP-BE-003 흡수(P2) — 내 다이어리 목록 조회 쿼리. editStatus는 P1과 동일 매핑(DRAFT=recording|editing,
// COMPLETED=completed, 신규 필드 아님). sort 기본값은 서비스에서 'updated'로 처리.
export class ListTripsQueryDto {
  @ApiPropertyOptional({ description: 'DRAFT(recording·editing) | COMPLETED — Trip.status 매핑값' })
  @IsOptional() @IsIn(['DRAFT', 'COMPLETED']) editStatus?: 'DRAFT' | 'COMPLETED';
  @ApiPropertyOptional({ description: 'updated(최근수정순, 기본) | created(생성순)' })
  @IsOptional() @IsIn(['updated', 'created']) sort?: 'updated' | 'created';
  @ApiPropertyOptional({ description: '1부터 시작하는 페이지 번호' })
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() page?: number;
  @ApiPropertyOptional({ description: '페이지당 개수' })
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() pageSize?: number;
}

// MP-BE-014 흡수(P2) — 원자적 게시. friends는 이 액션의 대상이 아님(PUBLIC/PRIVATE 둘 중 하나 선택).
export class PublishTripDto {
  @IsIn(['private', 'public']) visibility!: 'private' | 'public';
}
