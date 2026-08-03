import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PlacesService } from './places.service';
import { PlaceDetailResponseDto, TourApiResultDto } from './dto/place-response.dto';

// 전역 프리픽스 적용 → 실제 경로는 /api/v1/places, /api/v1/festivals, /api/v1/courses
// 인증 불필요(공개 검색) — TourAPI 프록시(캐시 경유, 서버 쿼터 보호).
@ApiTags('places')
@Controller()
export class PlacesController {
  constructor(private readonly places: PlacesService) {}

  @ApiOperation({ summary: '좌표 주변 관광지 검색(반경 기본 3km)' })
  @ApiResponse({ status: 200, type: TourApiResultDto })
  @Get('places/nearby')
  nearby(
    @Query('lat') lat: string,
    @Query('lng') lng: string,
    @Query('radius') radius?: string,
    @Query('type') type?: string,
    @Query('rows') rows?: string,
  ) {
    return this.places.nearby(lat, lng, radius ?? '3000', type, rows ?? '12');
  }

  @ApiOperation({ summary: '키워드로 장소 검색' })
  @ApiResponse({ status: 200, type: TourApiResultDto })
  @Get('places/search')
  search(@Query('q') q: string, @Query('type') type?: string, @Query('rows') rows?: string) {
    return this.places.search(q, type, rows ?? '12');
  }

  @ApiOperation({ summary: '장소 상세(공통정보+소개+이미지+주변 추천+소속 코스)' })
  @ApiResponse({ status: 200, type: PlaceDetailResponseDto })
  // 주의: 고정 경로(nearby/search)보다 아래에 둬 라우팅 충돌 방지
  @Get('places/:contentId')
  detail(@Param('contentId') contentId: string, @Query('contentTypeId') contentTypeId?: string) {
    return this.places.detail(contentId, contentTypeId ?? '12');
  }

  @ApiOperation({ summary: '지역·기간별 축제 목록' })
  @ApiResponse({ status: 200, type: TourApiResultDto })
  @Get('festivals')
  festivals(@Query('date') date?: string, @Query('areaCode') areaCode?: string, @Query('rows') rows?: string) {
    return this.places.festivals(date, areaCode, rows ?? '12');
  }

  @ApiOperation({ summary: 'TourAPI 여행코스 목록(B9 AI 코스 생성과 다름 — 이건 TourAPI 가 제공하는 기성 코스 프록시)' })
  @ApiResponse({ status: 200, type: TourApiResultDto })
  @Get('courses')
  courses(@Query('areaCode') areaCode?: string, @Query('rows') rows?: string) {
    return this.places.courses(areaCode ?? '32', rows ?? '9');
  }
}
