import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class RecommendQueryDto {
  @ApiPropertyOptional({ description: '추천 개수(1~20)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) limit?: number;
  @ApiPropertyOptional({ description: 'TourAPI 시도 코드. 미지정 시 프로필의 선호 지역을 쓴다' })
  @IsOptional() @Type(() => Number) @IsInt() area?: number; // TourAPI areaCode (미지정 시 프로필 선호지역)
  // 소프트 온보딩 — 가입 시 스킵 가능한 여행 스타일 선택값을 저장 프로필 없이 그대로 전달(콤마구분, 예: styles=자연,역사).
  // profile.travelStyles 와 합쳐져 theme 신호로 들어감(둘 다 없으면 blank 취급 — §recommend.service isBlank).
  @ApiPropertyOptional({ description: "여행 스타일 콤마구분(예: 자연,힐링). 미지정 시 프로필 값 사용" })
  @IsOptional() @IsString() @MaxLength(200) styles?: string;
}

export class RecommendNowQueryDto {
  @ApiProperty({ description: '현위치 위도(WGS84)' })
  @Type(() => Number) @IsNumber() lat!: number;
  @ApiProperty({ description: '현위치 경도(WGS84)' })
  @Type(() => Number) @IsNumber() lng!: number;
  @ApiPropertyOptional({ description: '검색 반경(m, 500~20000)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(500) @Max(20000) radius?: number;
  @ApiPropertyOptional({ description: '추천 개수(1~20)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) limit?: number;
}

// MAP-BE-014 흡수(P1) — 지도 행동 액션 추가. 기존 5종은 그대로 두고 뒤에 덧붙이기만 함(무회귀 —
// 기존 클라이언트가 보내던 값은 계속 유효). 지도 액션은 대문자 SNAKE 로 통일해 기존 소문자 5종과
// 눈으로 구분되게 했다(둘은 수집 시기·용도가 달라 나중에 집계에서 분리하기 쉬움).
// MAP-BE-014 — 지도 행동 액션. 서버가 직접 쏘는 것과 클라이언트가 POST /behaviors 로 보내는 것을
// 구분해 둔다(전자를 "껍데기"로 오해하지 않게). 상세 배선표는 docs/10_BACKEND_GUIDE.md §6-3.
export const MAP_BEHAVIOR_ACTIONS = [
  // ── server-emitted: 해당 API 가 호출되면 서버가 자동으로 남긴다 ──
  'MAP_ENTER', // 찜 마커 조회 / bbox 영역 조회
  'MAP_SEARCH', // 지도 검색(002)
  'MAP_FILTER', // 카테고리 필터(004) — "전체"가 아닌 필터가 실제로 걸렸을 때만
  'PLACE_SAVE', // 찜(006)
  'PLACE_UNSAVE', // 찜 해제(007)
  'PLACE_DETAIL_VIEW', // 장소 상세(005) — 마커를 탭하면 이게 호출되므로 사실상 마커 클릭과 동일 이벤트
  'DIARY_SAVE', // 다이어리 저장(북마크) — PLACE_SAVE 와 대칭
  'DIARY_UNSAVE', // 다이어리 저장 해제 — PLACE_UNSAVE 와 대칭
  'DIARY_IMPRESSION', // 관련 다이어리 목록 노출(008)
  'ROUTE_REQUEST', // 길찾기(010)
  'NAVIGATION_START', // 외부 안내 시작(013) — 자체 내비 미구현, 연결 시점만 기록

  // ── client-emitted: 서버 호출이 없는 순수 앱 내 인터랙션이라 **프론트가 POST /behaviors 로 보낸다** ──
  // 서버가 대신 쏠 수 없다(쏘면 의미 없는 중복 로그만 쌓임).
  'MAP_MARKER_CLICK', // 마커 탭 — 상세를 열면 PLACE_DETAIL_VIEW 가 별도로 남으므로 보통은 불필요, 탭만 하고 안 여는 경우를 구분하고 싶을 때만
  'DIARY_CLICK', // 관련 다이어리 카드 탭 — 앱 내 화면 전환이라 서버 호출 자체가 없음
] as const;

export const BEHAVIOR_ACTIONS = ['view', 'save', 'like', 'watch', 'visit', ...MAP_BEHAVIOR_ACTIONS] as const;

export class CreateBehaviorDto {
  @IsIn(BEHAVIOR_ACTIONS) action!: (typeof BEHAVIOR_ACTIONS)[number];
  @IsOptional() @IsString() @MaxLength(64) contentId?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(10) weight?: number;
  // MAP-BE-014 — 지도 행동의 집계 축(전부 선택). 지도 외 액션에선 안 보내면 됨.
  @IsOptional() @IsString() @MaxLength(32) categoryCode?: string;
  @IsOptional() @Type(() => Number) @IsInt() regionId?: number;
}
