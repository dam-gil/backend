import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { MAP_CATEGORIES } from '../map-category.util';
import { TRAVEL_MODES, TravelMode } from '../map-directions.service';

/** category 는 문자열(콤마구분) 또는 배열 둘 다 허용 — 파싱·검증은 parseMapCategories() 가 담당(400 포함). */
export class MapCategoryQueryDto {
  // ⚠️ 타입이 `string | string[]` 유니온이라 swagger CLI 플러그인이 스키마를 추론하지 못하고
  // `$ref: Object` 라는 무의미한 스키마를 만든다 — 그래서 문서용 타입을 명시한다(런타임 동작 무관).
  @ApiPropertyOptional({
    type: String,
    example: 'ATTRACTION,CAFE',
    description: `콤마구분 복수 선택(배열 형태도 허용). 미지정=전체(${MAP_CATEGORIES.join('/')})`,
  })
  @IsOptional()
  category?: string | string[];
}

export class MapSearchQueryDto extends MapCategoryQueryDto {
  @ApiProperty({ description: '검색 키워드(1~100자)' })
  @IsString() @MinLength(1) @MaxLength(100) q!: string;
  @ApiPropertyOptional({ description: '가져올 개수(문자열). 미지정 시 15 — 숙박·무좌표·미선택 카테고리가 걸러져 실제 결과는 이보다 적을 수 있다' })
  @IsOptional() @IsString() @MaxLength(3) rows?: string;

  // 현위치. lat·lng 를 **둘 다** 줘야 거리순 정렬 + distanceMeters 가 붙는다(하나만 주면 무시).
  // 조회 자체는 좌표와 무관하게 정확도순이다 — 좌표는 랭킹·거리표시에만 쓴다.
  @ApiPropertyOptional({ description: '현위치 위도. lng 와 함께 주면 거리순 정렬 + distanceMeters 제공' })
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90) lat?: number;
  @ApiPropertyOptional({ description: '현위치 경도' })
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180) lng?: number;
}

/**
 * MAP-BE-003 — 지도 영역(bbox) 조회. 완료조건이 "북동/남서" 기준이라 중심+반경 대신 4좌표를 받는다.
 * 4개 모두 필수(하나라도 빠지면 영역이 성립 안 함). sw<ne·면적상한 검증은 MapService 에서
 * 도메인 에러(VALIDATION/BBOX_TOO_LARGE)로 처리한다.
 */
export class MapBboxQueryDto extends MapCategoryQueryDto {
  @ApiProperty({ description: '지도 화면 남서쪽 위도' })
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) swLat!: number;
  @ApiProperty({ description: '지도 화면 남서쪽 경도' })
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) swLng!: number;
  @ApiProperty({ description: '지도 화면 북동쪽 위도(swLat 보다 커야 함)' })
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) neLat!: number;
  @ApiProperty({ description: '지도 화면 북동쪽 경도(swLng 보다 커야 함)' })
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) neLng!: number;
  @ApiPropertyOptional({ description: '최대 개수(1~200). 미지정 시 100 — 초과하면 응답의 truncated 가 true' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

/**
 * 현위치(009) — lat/lng 는 "둘 다 있거나 둘 다 없거나". 하나만 보내면 거리 계산이 불가능한데
 * 조용히 무시하면 클라이언트가 왜 distanceKm 이 안 오는지 모르므로 400 으로 알린다.
 */
export class MapPlaceDetailQueryDto {
  // @IsOptional() 을 같이 쓰면 "undefined 면 무조건 통과"가 먼저 걸려서 한쪽만 보낸 케이스를 못 잡는다
  // — 그래서 @ValidateIf 만 쓴다: 둘 중 하나라도 오면 둘 다 숫자여야 함(안 오면 둘 다 검증 스킵).
  @ValidateIf((o) => o.lat !== undefined || o.lng !== undefined)
  @Type(() => Number)
  @IsNumber()
  @ApiPropertyOptional({ description: '현위치 위도 — lng 와 함께 주면 응답에 distanceKm 이 붙는다(둘 중 하나만 주면 400)' })
  lat?: number;

  @ValidateIf((o) => o.lat !== undefined || o.lng !== undefined)
  @Type(() => Number)
  @IsNumber()
  @ApiPropertyOptional({ description: '현위치 경도 — lat 와 반드시 함께 보낸다' })
  lng?: number;
}

/** MAP-BE-008 — 관련 다이어리 목록 페이지네이션(우리 목록 컨벤션 정합). */
export class MapDiaryQueryDto {
  @ApiPropertyOptional({ description: '1부터 시작하는 페이지 번호. 미지정 시 1' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @ApiPropertyOptional({ description: '페이지당 개수(1~50). 미지정 시 20' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) pageSize?: number;
}

// ── MAP-BE-010/011/012/013 — 길찾기 ────────────────────────────────────────
// ⚠️ 좌표를 body 로 받는다(POST). 쿼리스트링에 현위치를 넣으면 액세스 로그·리퍼러에 남아
// "현위치는 경로 계산에만 쓰고 장기 보관 금지"(DATA-009-④)와 충돌한다.
export class GeoPointDto {
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) lat!: number;
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) lng!: number;
}

export class DirectionsDestinationDto extends GeoPointDto {
  /** 도착지 장소 id(선택) — 있으면 행동로그 축으로만 쓰고 좌표는 위 lat/lng 를 신뢰한다. */
  @IsOptional() @IsString() @MaxLength(64) placeId?: string;
}

export class DirectionsRequestDto {
  @ValidateNested() @Type(() => GeoPointDto) origin!: GeoPointDto;
  @ValidateNested() @Type(() => DirectionsDestinationDto) destination!: DirectionsDestinationDto;
  /** 012 — 수단만 바꿔 재호출하면 출발·도착이 그대로 유지된다(서버 무상태). */
  @IsIn(TRAVEL_MODES) mode!: TravelMode;
}

/**
 * MAP-BE-013 — 안내(내비) 연결 **문서 전용** body 스키마.
 *
 * navigate 핸들러는 `destination`·`mode` 만 쓰고 `origin` 은 읽지 않는다(런타임도 강제하지 않음 —
 * origin 없이 200 반환 실측). 그런데 요청 DTO 를 directions 와 공유하면 문서상 origin 이 required 로
 * 보여서, **프론트가 쓰지도 않는 현위치 좌표를 보내도록 유도**한다. 이는 "내비 딥링크에 출발지를 싣지
 * 않는다"(DATA-009-④와 같은 취지)는 결정과 정면으로 충돌한다.
 * → 그래서 @ApiBody 로 이 스키마를 씌워 문서에서 origin 을 지운다. 내비 앱이 현위치를 알아서
 *   출발지로 잡으므로 origin 자체가 불필요하다. (런타임 검증은 DirectionsRequestDto 그대로 — 무변경)
 */
export class NavigateRequestDto {
  @ApiProperty({ type: DirectionsDestinationDto })
  destination!: DirectionsDestinationDto;

  @ApiProperty({ enum: [...TRAVEL_MODES], example: 'CAR' })
  mode!: TravelMode;
}
