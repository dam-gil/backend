import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { DirectionsRequestDto, MapBboxQueryDto, MapDiaryQueryDto, MapPlaceDetailQueryDto, MapSearchQueryDto, NavigateRequestDto } from './dto/map.dto';
import { DirectionsResponseDto, MapBboxResponseDto, MapDiaryListResponseDto, MapMarkersResponseDto, MapPlaceDetailResponseDto, MapSearchResponseDto, NavigateResponseDto } from './dto/map-response.dto';
import { MAP_CATEGORIES, parseMapCategories } from './map-category.util';
import { MapService } from './map.service';

// 실제 경로: /api/v1/map/*  (전부 인증 필요 — 찜 상태가 응답에 들어가므로)
// 기존 /places·/saves·/search 는 건드리지 않고, 지도 화면 전용 조립만 여기서 한다(무회귀).
@ApiTags('map')
@ApiBearerAuth('access-token')
@Controller('map')
@UseGuards(JwtAuthGuard)
export class MapController {
  constructor(private readonly map: MapService) {}


  @ApiOperation({
    summary: '길찾기 — MAP-BE-010/011/012',
    description:
      '서버가 카카오 모빌리티를 대리 호출하고 공통 구조(MAP-DATA-011)로 정규화한다(REST 키는 프론트에 안 나감). ' +
      '⚠️ 실제 경로가 나오는 수단은 CAR 뿐 — TRANSIT/WALK/BICYCLE 은 supported:false + reason:PROVIDER_UNSUPPORTED 로 200 반환(에러 아님)하며 외부 호출도 하지 않는다. ' +
      '이동수단 변경(012)은 같은 body 에 mode 만 바꿔 재호출하면 출발·도착이 그대로 유지된다. ' +
      '좌표를 body 로 받는 이유는 쿼리스트링에 현위치가 남지 않게 하기 위함(DATA-009-④).',
  })
  @ApiResponse({ status: 200, type: DirectionsResponseDto })
  @ApiResponse({ status: 400, description: 'VALIDATION(좌표·수단 오류)', type: ErrorResponseDto })
  @ApiResponse({ status: 503, description: 'DIRECTIONS_UPSTREAM_FAILED(외부 길찾기 일시 장애 — 지도/상세 기능에는 영향 없음)', type: ErrorResponseDto })
  @HttpCode(HttpStatus.OK)
  @Post('directions')
  directions(@CurrentUser() u: AuthUser, @Body() dto: DirectionsRequestDto) {
    return this.map.getDirections(u.id, dto.origin, dto.destination, dto.mode);
  }

  @ApiOperation({
    summary: '외부 안내(내비) 연결 파라미터 — MAP-BE-013',
    description:
      '자체 turn-by-turn 은 구현하지 않는다 — 카카오 앱 딥링크/웹 폴백 URL 만 만들어 넘긴다. ' +
      '길찾기는 카카오에 전면 위임하므로 **네 수단(CAR·TRANSIT·WALK·BICYCLE) 전부** 유효한 링크를 준다 — ' +
      'CAR 은 카카오내비 스킴(목적지 이름 포함), 나머지는 카카오맵 길찾기 스킴(by=publictransit|foot|bicycle). ' +
      'in-app 폴리라인(POST /map/directions)은 모빌리티 REST 제약으로 여전히 CAR 전용 — 별개 기능이다. ' +
      'NAVIGATION_START 는 best-effort 로 기록되며 적재 실패가 안내 연결을 막지 않는다. ' +
      '⚠️ body 에 출발지(origin)를 보내지 말 것 — 내비 앱이 현위치를 알아서 출발지로 잡으므로 불필요하고, ' +
      '딥링크에 출발지를 싣지 않는다는 결정(DATA-009-④와 같은 취지)과도 맞지 않는다. destination·mode 만 보낸다.',
  })
  @ApiBody({ type: NavigateRequestDto })
  @ApiResponse({ status: 200, type: NavigateResponseDto })
  @ApiResponse({ status: 400, description: 'VALIDATION(도착지 좌표·수단 오류)', type: ErrorResponseDto })
  @HttpCode(HttpStatus.OK)
  @Post('directions/navigate')
  navigate(@CurrentUser() u: AuthUser, @Body() dto: DirectionsRequestDto) {
    return this.map.navigate(u.id, dto.destination, dto.mode);
  }

  @ApiOperation({
    summary: '초기 지도 찜 마커 — MAP-BE-001',
    description: '내 찜 목록 중 좌표가 확인된 것만 마커로. 숙박(ACCOMMODATION) 제외, 찜 0건이면 빈 배열',
  })
  @ApiQuery({ name: 'category', required: false, description: `콤마구분 복수 선택. 미지정=전체(${MAP_CATEGORIES.join('/')})` })
  @ApiResponse({ status: 200, type: MapMarkersResponseDto })
  @ApiResponse({ status: 400, description: 'CATEGORY_NOT_SUPPORTED(숙박) | VALIDATION(알 수 없는 코드)', type: ErrorResponseDto })
  @Get('saved-markers')
  savedMarkers(@CurrentUser() u: AuthUser, @Query('category') category?: string) {
    return this.map.savedMarkers(u.id, parseMapCategories(category));
  }

  @ApiOperation({
    summary: '지도 영역(bbox) 장소 조회 — MAP-BE-003',
    description:
      '현재 지도 화면의 남서/북동 좌표로 조회. 동일 placeId 중복 없음, limit 기본 100·최대 200(초과 시 truncated=true). ' +
      '⚠️ 응답의 coverage/activeFilter 플래그를 반드시 확인할 것 — 현재 소스(place_cache)는 조회된 적 있는 장소만 있어 ' +
      'coverage=partial 이고, 운영상태 컬럼이 없어 activeFilter=false(ACTIVE 필터 미적용)다. 둘 다 Place master 전환 시 해소된다.',
  })
  @ApiResponse({ status: 200, type: MapBboxResponseDto })
  @ApiResponse({ status: 400, description: 'VALIDATION(sw>=ne) | BBOX_TOO_LARGE(영역 과대) | CATEGORY_NOT_SUPPORTED', type: ErrorResponseDto })
  @Get('places')
  placesInBbox(@CurrentUser() u: AuthUser, @Query() query: MapBboxQueryDto) {
    return this.map.placesInBbox(
      u.id,
      { swLat: query.swLat, swLng: query.swLng, neLat: query.neLat, neLng: query.neLng },
      parseMapCategories(query.category),
      query.limit,
    );
  }

  @ApiOperation({
    summary: '지도 장소 검색 — MAP-BE-002/004',
    description:
      'TourAPI(관광 데이터셋) + 카카오(일반 상호)를 **병렬 조회해 병합**한다. 같은 실물은 한 건으로 합치고' +
      '(이름 완전일치 + 좌표 500m 이내), 병합된 항목은 좌표·거리는 카카오, placeId·상세는 TourAPI 를 쓴다. ' +
      'lat·lng 를 주면 distanceMeters 가 붙고 거리순으로 정렬된다(미지정 시 정확도순 + null). ' +
      '숙박·무좌표·미선택 카테고리는 제외되어 요청 rows 보다 적을 수 있고, 한쪽 소스가 실패하면 ' +
      'degradedSources 에 표시된 채 나머지만 반환한다.',
  })
  @ApiResponse({ status: 200, type: MapSearchResponseDto })
  @ApiResponse({ status: 400, description: 'VALIDATION(q 누락·100자 초과) | CATEGORY_NOT_SUPPORTED(숙박) | VALIDATION(알 수 없는 코드)', type: ErrorResponseDto })
  @Get('search')
  search(@CurrentUser() u: AuthUser, @Query() query: MapSearchQueryDto) {
    // lat·lng 는 **둘 다** 있을 때만 거리 계산에 쓴다(하나만 오면 무시 — 상세와 같은 규약).
    const from = query.lat != null && query.lng != null ? { lat: query.lat, lng: query.lng } : undefined;
    return this.map.search(u.id, query.q, parseMapCategories(query.category), query.rows ?? '15', from);
  }

  @ApiOperation({
    summary: '장소의 관련 다이어리 목록 — MAP-BE-008',
    description:
      '그 장소를 방문한 COMPLETED+PUBLIC 다이어리를 랭킹해서 반환(삭제·탈퇴 작성자·비공개·차단 제외). ' +
      '상세(MAP-BE-005)의 diaryCount 와 완전히 같은 필터를 쓰므로 개수와 목록 길이가 항상 일치한다. ' +
      '⚠️ 응답의 signals 를 확인할 것 — save·view 신호는 아직 집계되지 않아 점수가 실질 좋아요순으로 축약된다.',
  })
  @ApiResponse({ status: 200, type: MapDiaryListResponseDto })
  @ApiResponse({ status: 400, description: 'VALIDATION(page<1 · pageSize 범위 1~50 위반)', type: ErrorResponseDto })
  @ApiParam({ name: 'placeId', description: 'TourAPI contentId 또는 kakao_ 접두 id' })
  @Get('places/:placeId/diaries')
  relatedDiaries(@CurrentUser() u: AuthUser, @Param('placeId') placeId: string, @Query() query: MapDiaryQueryDto) {
    return this.map.relatedDiaries(u.id, placeId, query.page ?? 1, query.pageSize ?? 20);
  }

  @ApiOperation({
    summary: '지도 장소 상세 — MAP-BE-005/009/015',
    description: '기존 /places/{id} + 찜여부·공개완료 다이어리수·(현위치 주면)직선거리. 길찾기용 placeId/좌표 포함',
  })
  @ApiResponse({ status: 200, type: MapPlaceDetailResponseDto })
  @ApiResponse({ status: 400, description: 'VALIDATION(lat·lng 중 하나만 보낸 경우 — 거리 계산 불가를 조용히 넘기지 않는다)', type: ErrorResponseDto })
  @ApiParam({ name: 'placeId', description: 'TourAPI contentId 또는 kakao_ 접두 id' })
  @Get('places/:placeId')
  placeDetail(@CurrentUser() u: AuthUser, @Param('placeId') placeId: string, @Query() query: MapPlaceDetailQueryDto) {
    const from = query.lat != null && query.lng != null ? { lat: query.lat, lng: query.lng } : undefined;
    return this.map.placeDetail(u.id, placeId, from);
  }
}
