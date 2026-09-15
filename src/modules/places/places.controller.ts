import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { KakaoPlaceUpsertResponseDto, NearbySearchResponseDto, UpsertKakaoPlaceDto } from './dto/kakao-place.dto';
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
  @ApiQuery({ name: 'lat', required: true, description: '중심 위도(WGS84)' })
  @ApiQuery({ name: 'lng', required: true, description: '중심 경도(WGS84)' })
  @ApiQuery({ name: 'radius', required: false, description: '검색 반경(m). 미지정 시 3000' })
  @ApiQuery({ name: 'type', required: false, description: 'TourAPI contentTypeId(12=관광지, 14=문화시설, 15=축제, 39=음식점 등). 미지정 시 전체' })
  @ApiQuery({ name: 'rows', required: false, description: '가져올 개수. 미지정 시 12' })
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
  @ApiQuery({ name: 'q', required: true, description: '검색 키워드' })
  @ApiQuery({ name: 'type', required: false, description: 'TourAPI contentTypeId(12=관광지, 14=문화시설, 15=축제, 39=음식점 등). 미지정 시 전체' })
  @ApiQuery({ name: 'rows', required: false, description: '가져올 개수. 미지정 시 12' })
  @Get('places/search')
  search(@Query('q') q: string, @Query('type') type?: string, @Query('rows') rows?: string) {
    return this.places.search(q, type, rows ?? '12');
  }

  @ApiOperation({
    summary: '내 주변 키워드 장소 검색(사진 태깅용)',
    description:
      '카페·식당 등 일반 상호를 **가까운 순**으로 찾는다. lat/lng 를 주면 거리순(sort=distance)으로 ' +
      '정렬되고 각 항목에 distanceMeters(미터)가 실린다 — 프론트가 따로 정렬할 필요가 없다. ' +
      '좌표를 안 주면 정확도순으로 폴백하고 distanceMeters 는 null 이다. ' +
      '결과의 `kakaoPlace` 를 그대로 POST /places/from-kakao 에 넘겨 contentId 를 받고, ' +
      'PATCH /trips/{id}/items/{itemId}/location 에 쓰면 태깅이 완성된다. ' +
      '⚠️ 관광지 검색은 GET /places/search(TourAPI)를 계속 쓸 것 — 용도가 다르다. ' +
      '이 라우트는 우리 카카오 일일 쿼터를 쓰므로 인증이 필요하다(익명 호출이 쿼터를 소진하면 ' +
      'AI 코스 생성·카테고리 검색까지 같이 막힌다).',
  })
  @ApiBearerAuth('access-token')
  @ApiResponse({ status: 200, type: NearbySearchResponseDto })
  @ApiResponse({ status: 400, description: 'VALIDATION — q 누락' })
  @ApiResponse({ status: 503, description: 'KAKAO_QUOTA_EXCEEDED — 일일 카카오 한도 초과' })
  @ApiQuery({ name: 'q', required: true, description: '검색 키워드(상호명 등)' })
  @ApiQuery({ name: 'lat', required: false, description: '중심 위도. lng 와 함께 주면 거리순 정렬' })
  @ApiQuery({ name: 'lng', required: false, description: '중심 경도' })
  @ApiQuery({
    name: 'radius',
    required: false,
    description:
      '반경(m). **미지정 시 거리 제한 없음** — 전국에서 찾아 거리순으로만 정렬한다(이름을 아는 먼 장소도 잡힌다). ' +
      '주면 그 반경 안으로만 한정하며 카카오 상한 20000 으로 잘린다.',
  })
  @ApiQuery({ name: 'size', required: false, description: '개수(1~15). 미지정 15' })
  @UseGuards(JwtAuthGuard)
  @Get('places/nearby-search')
  nearbySearch(
    @Query('q') q: string,
    @Query('lat') lat?: string,
    @Query('lng') lng?: string,
    @Query('radius') radius?: string,
    @Query('size') size?: string,
  ) {
    return this.places.nearbySearch(q, {
      lat,
      lng,
      radius: radius ? Number(radius) : undefined,
      size: size ? Number(size) : undefined,
    });
  }

  @ApiOperation({
    summary: '카카오에서 고른 장소를 캐시에 등록하고 contentId 발급',
    description:
      '사진에 위치를 태깅할 때 쓴다. 카카오 로컬 API 의 place 객체를 그대로 보내면 place_cache 에 ' +
      'upsert 하고 `contentId`(= `kakao_{카카오 place id}`)를 돌려준다. ' +
      '⚠️ 그 contentId 를 PATCH /trips/{id}/items/{itemId}/location 의 placeContentId 로 넘길 것 — ' +
      '카카오 raw place id 를 직접 넣으면 place_cache miss 라 장소명·지도 상세·관련 다이어리가 끊긴다. ' +
      'contentId 가 카카오 id 에서 결정적으로 파생돼 같은 장소를 몇 번 보내도 중복 행이 생기지 않는다(멱등). ' +
      '이 라우트만 인증이 필요하다(캐시에 행을 만드는 쓰기라서 — 나머지 조회 라우트는 그대로 공개).',
  })
  @ApiBearerAuth('access-token')
  @ApiBody({ type: UpsertKakaoPlaceDto })
  @ApiResponse({ status: 200, type: KakaoPlaceUpsertResponseDto })
  @ApiResponse({ status: 400, description: 'VALIDATION — id 누락 또는 좌표가 한국 범위 밖(x=경도/y=위도 확인)' })
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('places/from-kakao')
  upsertFromKakao(@Body() dto: UpsertKakaoPlaceDto) {
    return this.places.upsertFromKakao(dto);
  }

  @ApiOperation({ summary: '장소 상세(공통정보+소개+이미지+주변 추천+소속 코스)' })
  @ApiResponse({ status: 200, type: PlaceDetailResponseDto })
  // 주의: 고정 경로(nearby/search)보다 아래에 둬 라우팅 충돌 방지
  @ApiParam({ name: 'contentId', description: 'TourAPI contentId' })
  @ApiQuery({ name: 'contentTypeId', required: false, description: 'TourAPI contentTypeId. 미지정 시 12(관광지)' })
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
  @ApiQuery({ name: 'date', required: false, description: '기준일(YYYYMMDD). 이 날짜 이후 시작·진행 중인 축제를 조회. 미지정 시 오늘(KST)' })
  @ApiQuery({ name: 'areaCode', required: false, description: 'TourAPI 시도 코드(GET /meta/areas 의 code). 미지정 시 전국' })
  @ApiQuery({ name: 'rows', required: false, description: 'pageSize 의 하위호환 별칭 — 둘 다 오면 pageSize 가 우선한다. 미지정 시 12' })
  @ApiQuery({ name: 'page', required: false, description: '1부터 시작하는 페이지 번호. 미지정 시 1' })
  @ApiQuery({ name: 'pageSize', required: false, description: '페이지당 개수(rows 보다 우선)' })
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
  @ApiQuery({ name: 'date', required: false, description: '기준일(YYYYMMDD). 이 날짜 이후 시작·진행 중인 축제를 조회. 미지정 시 오늘(KST)' })
  @ApiQuery({ name: 'areaCode', required: false, description: 'TourAPI 시도 코드(GET /meta/areas 의 code). 미지정 시 전국' })
  @ApiQuery({ name: 'rows', required: false, description: 'pageSize 의 하위호환 별칭 — 둘 다 오면 pageSize 가 우선한다. 미지정 시 12' })
  @ApiQuery({ name: 'page', required: false, description: '1부터 시작하는 페이지 번호. 미지정 시 1' })
  @ApiQuery({ name: 'pageSize', required: false, description: '페이지당 개수(rows 보다 우선)' })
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
  @ApiParam({ name: 'contentId', description: '축제 TourAPI contentId' })
  @Get('festivals/:contentId')
  festivalDetail(@Param('contentId') contentId: string) {
    return this.places.detail(contentId, '15'); // 기존 detail() 그대로 위임 — 로직 중복 없음
  }

  @ApiOperation({ summary: 'TourAPI 여행코스 목록(B9 AI 코스 생성과 다름 — 이건 TourAPI 가 제공하는 기성 코스 프록시)' })
  @ApiResponse({ status: 200, type: TourApiResultDto })
  @ApiQuery({ name: 'areaCode', required: false, description: 'TourAPI 시도 코드. 미지정 시 32(강원)' })
  @ApiQuery({ name: 'rows', required: false, description: '가져올 개수. 미지정 시 9' })
  @Get('courses')
  courses(@Query('areaCode') areaCode?: string, @Query('rows') rows?: string) {
    return this.places.courses(areaCode ?? '32', rows ?? '9');
  }
}
