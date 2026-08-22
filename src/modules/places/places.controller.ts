import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PlacesService } from './places.service';
import { PlaceDetailResponseDto, TourApiResultDto } from './dto/place-response.dto';
import { FestivalDetailResponseDto, FestivalListResponseDto } from './dto/festival-response.dto';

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

  @ApiOperation({
    summary: '지역·기간별 축제 목록(item 마다 진행상태 status 포함)',
    description:
      'items[].status = ongoing|upcoming|ended|unknown — 서버가 eventstartdate/eventenddate 와 오늘(KST)을 비교해 계산. ' +
      'TourAPI 기본 조회는 "아직 안 끝난" 축제만 주므로 실질적으로 ongoing/upcoming 이 내려온다. ' +
      '서버사이드 status 필터는 제공하지 않는다(TourAPI 에 status 개념이 없어 페이지 안에서 거르면 totalCount 와 어긋남) — 필터링은 프론트에서. ' +
      'rows 는 pageSize 의 하위호환 별칭(둘 다 오면 pageSize 우선).',
  })
  @ApiResponse({ status: 200, type: FestivalListResponseDto })
  @Get('festivals')
  festivals(
    @Query('date') date?: string,
    @Query('areaCode') areaCode?: string,
    @Query('rows') rows?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.places.festivals(date, areaCode, rows ?? '12', Number(page) || 1, pageSize ? Number(pageSize) : undefined);
  }

  @ApiOperation({ summary: '축제 목록 DB 조회 검증용' })
  @ApiResponse({ status: 200, type: FestivalListResponseDto })
  @Get('festivals/db')
  festivalsFromDb(
    @Query('date') date?: string,
    @Query('areaCode') areaCode?: string,
    @Query('rows') rows?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.places.festivalsFromDb(
      date,
      areaCode,
      rows ?? '12',
      Number(page) || 1,
      pageSize ? Number(pageSize) : undefined,
    );
  }

  @ApiOperation({
    summary: '축제 상세(공통정보+축제 전용 소개+이미지+주변 축제)',
    description: 'GET /places/{contentId}?contentTypeId=15 와 동일 데이터·동일 캐시를 쓰는 축제 전용 별칭(프론트 계약 가독성용).',
  })
  @ApiResponse({ status: 200, type: FestivalDetailResponseDto })
  // 주의: 고정 경로('festivals')보다 아래에 둬 라우팅 충돌 방지(위 detail 라우트와 동일 원칙)
  @Get('festivals/:contentId')
  festivalDetail(@Param('contentId') contentId: string) {
    return this.places.detail(contentId, '15'); // 기존 detail() 그대로 위임 — 로직 중복 없음
  }

  @ApiOperation({ summary: 'TourAPI 여행코스 목록(B9 AI 코스 생성과 다름 — 이건 TourAPI 가 제공하는 기성 코스 프록시)' })
  @ApiResponse({ status: 200, type: TourApiResultDto })
  @Get('courses')
  courses(@Query('areaCode') areaCode?: string, @Query('rows') rows?: string) {
    return this.places.courses(areaCode ?? '32', rows ?? '9');
  }
}
