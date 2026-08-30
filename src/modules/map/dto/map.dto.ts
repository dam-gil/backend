import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { TRAVEL_MODES, TravelMode } from '../map-directions.service';

/** category 는 문자열(콤마구분) 또는 배열 둘 다 허용 — 파싱·검증은 parseMapCategories() 가 담당(400 포함). */
export class MapCategoryQueryDto {
  @IsOptional() category?: string | string[];
}

export class MapSearchQueryDto extends MapCategoryQueryDto {
  @IsString() @MinLength(1) @MaxLength(100) q!: string;
  @IsOptional() @IsString() @MaxLength(3) rows?: string;
}

/**
 * MAP-BE-003 — 지도 영역(bbox) 조회. 완료조건이 "북동/남서" 기준이라 중심+반경 대신 4좌표를 받는다.
 * 4개 모두 필수(하나라도 빠지면 영역이 성립 안 함). sw<ne·면적상한 검증은 MapService 에서
 * 도메인 에러(VALIDATION/BBOX_TOO_LARGE)로 처리한다.
 */
export class MapBboxQueryDto extends MapCategoryQueryDto {
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) swLat!: number;
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) swLng!: number;
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) neLat!: number;
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) neLng!: number;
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
  lat?: number;

  @ValidateIf((o) => o.lat !== undefined || o.lng !== undefined)
  @Type(() => Number)
  @IsNumber()
  lng?: number;
}

/** MAP-BE-008 — 관련 다이어리 목록 페이지네이션(우리 목록 컨벤션 정합). */
export class MapDiaryQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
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
