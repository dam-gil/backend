import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { MapPlaceDetailQueryDto, MapSearchQueryDto } from './dto/map.dto';
import { MapMarkersResponseDto, MapPlaceDetailResponseDto, MapSearchResponseDto } from './dto/map-response.dto';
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
    summary: '초기 지도 찜 마커 — MAP-BE-001',
    description: '내 찜 목록 중 좌표가 확인된 것만 마커로. 숙박(ACCOMMODATION) 제외, 찜 0건이면 빈 배열',
  })
  @ApiQuery({ name: 'category', required: false, description: `콤마구분 복수 선택. 미지정=전체(${MAP_CATEGORIES.join('/')})` })
  @ApiResponse({ status: 200, type: MapMarkersResponseDto })
  @ApiResponse({ status: 400, description: 'CATEGORY_NOT_SUPPORTED(숙박) | VALIDATION(알 수 없는 코드)' })
  @Get('saved-markers')
  savedMarkers(@CurrentUser() u: AuthUser, @Query('category') category?: string) {
    return this.map.savedMarkers(u.id, parseMapCategories(category));
  }

  @ApiOperation({
    summary: '지도 장소 검색 — MAP-BE-002/004',
    description: '기존 /places/search(TourAPI) 재사용 + 지도 공통형식 변환. 숙박·무좌표·미선택 카테고리는 제외되어 요청 rows 보다 적을 수 있음',
  })
  @ApiResponse({ status: 200, type: MapSearchResponseDto })
  @Get('search')
  search(@CurrentUser() u: AuthUser, @Query() query: MapSearchQueryDto) {
    return this.map.search(u.id, query.q, parseMapCategories(query.category), query.rows ?? '15');
  }

  @ApiOperation({
    summary: '지도 장소 상세 — MAP-BE-005/009/015',
    description: '기존 /places/{id} + 찜여부·공개완료 다이어리수·(현위치 주면)직선거리. 길찾기용 placeId/좌표 포함',
  })
  @ApiResponse({ status: 200, type: MapPlaceDetailResponseDto })
  @ApiResponse({ status: 400, description: 'lat·lng 중 하나만 보낸 경우' })
  @Get('places/:placeId')
  placeDetail(@CurrentUser() u: AuthUser, @Param('placeId') placeId: string, @Query() query: MapPlaceDetailQueryDto) {
    const from = query.lat != null && query.lng != null ? { lat: query.lat, lng: query.lng } : undefined;
    return this.map.placeDetail(u.id, placeId, from);
  }
}
