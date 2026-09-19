import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MediaKind, TripStatus, Visibility } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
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
  /**
   * 다이어리:지역 태깅(TR-DATA-002). canonical Region id — `sido:{areaCode}` 또는 `sgg:{areaCode}_{sigunguCode}`.
   *
   * ⚠️ **보통 보낼 필요가 없다.** 2026-09-19 부터 서버가 기록 장소의 주소에서 지역을 직접 도출한다
   * (위치 확정 `PATCH /trips/{id}/items/{itemId}/location` 과 게시 `PATCH /trips/{id}/publish` 시점에
   * 재계산). 여기서 준 값도 그 재계산으로 **대체된다** — 기록 장소에서 도출되지 않는 지역은 남지 않는다.
   *
   * ⚠️ canonical 형식이 아닌 값(예: TourAPI raw areaCode `"1"`)이나 존재하지 않는 지역은 **조용히
   * 드롭된다**(에러 없음). 응답의 `regionIds` 에 실제 저장된 것만 담기므로 그걸로 확인할 수 있다.
   */
  @ApiPropertyOptional({
    type: [String],
    example: ['sido:1', 'sgg:1_1'],
    description:
      'canonical Region id(`sido:N` / `sgg:N_M`). 보통 보낼 필요 없다 — 서버가 기록 장소 주소에서 도출해 ' +
      '위치확정·게시 시점에 재계산한다. 형식이 틀리거나 없는 지역은 조용히 드롭되고, 응답에는 저장된 것만 담긴다.',
  })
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
/**
 * 글자 색 허용 형식 — 6자리(#RRGGBB)와 **8자리(#RRGGBBAA, 알파)를 둘 다** 받는다.
 * 6자리만 받으면 프론트가 알파를 실어 보낼 때 전부 떨어져 나가 "색이 안 저장된다"가 재발한다.
 */
const HEX_COLOR = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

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

  /**
   * 글자 색 — `#RRGGBB` 또는 `#RRGGBBAA`(알파 포함). 예전엔 이 필드가 DTO 에 없어서
   * **ValidationPipe 의 whitelist 가 조용히 버렸고**, 색을 골라도 복원 시 기본색으로 돌아갔다.
   *
   * ⚠️ **형식이 틀리면 400 이 아니라 undefined 로 정제한다**(@Matches 대신 @Transform).
   * autosave 는 자주 불리고 유실 비용이 크다 — 색 하나가 틀렸다고 그 일자 editorState 전체가
   * 400 으로 거부되면 사용자가 방금 한 편집을 통째로 잃는다. 나쁜 색 하나만 떨구고 나머지는 저장한다.
   * (형식 오류를 사용자에게 알려야 하는 필드가 아니다 — 프론트 컬러픽커가 만들어 보내는 값이다.)
   */
  @ApiPropertyOptional({
    example: '#FF6B6B',
    description:
      'TEXT 글자색. `#RRGGBB` 또는 `#RRGGBBAA`(알파). 형식이 틀리면 **400 이 아니라 그 필드만 버리고** ' +
      '나머지는 저장한다(autosave 유실 방지). TEXT 외 타입에 와도 오류는 아니지만 렌더에 쓰이지 않는다.',
  })
  @ValidateIf((o) => o.objectType === 'TEXT')
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && HEX_COLOR.test(value) ? value : undefined))
  @IsString()
  color?: string;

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
