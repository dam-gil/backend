import { Controller, Get, Param, ParseIntPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiParam, ApiResponse, ApiTags, getSchemaPath } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser } from '../../common/auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/auth/optional-jwt-auth.guard';
import { GetDailyCourseQueryDto, ListPublicTripsQueryDto } from './dto/trip.dto';
import { PublicDailyCourseItemDto, PublicTripDetailDto, PublicTripListResponseDto } from './dto/trip-response.dto';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { TripsService } from './trips.service';

/**
 * TR-BE-013 흡수(P6) — 공개 여행 조회. **인증은 여전히 불필요**하다 — 토큰 없이도 200 이다.
 * rate limit은 AppThrottlerGuard가 전역(APP_GUARD)이라 자동 적용 — 비인증 요청은 IP 기준.
 * 실제 경로: /api/v1/public/trips ...
 *
 * 2026-09-17(애플 재심사 — 차단 커버리지): `OptionalJwtAuthGuard` 를 붙였다. **인증 필수로 바뀐 게
 * 아니다** — 토큰이 있으면 뷰어를 알아내 상호 차단 작성자를 빼고, 없으면(또는 만료·위조면) 그대로
 * 익명 통과시켜 기존 비인증 계약을 그대로 유지한다. 차단은 뷰어별 개념이라 뷰어를 식별하지 않고는
 * 필터 자체를 걸 수 없어서, 가드 없이 두면 "차단해도 공개 목록엔 그대로 보이는" 구멍이 남는다.
 * (TripsController 의 인증 필수 가드와 섞이지 않도록 컨트롤러가 분리돼 있는 구조는 그대로다.)
 */
@ApiTags('public-trips')
@ApiBearerAuth('access-token') // 선택적 — 토큰을 주면 차단 필터가 적용된다(없어도 200)
@Controller('public/trips')
@UseGuards(OptionalJwtAuthGuard)
export class PublicTripsController {
  constructor(private readonly trips: TripsService) {}

  @ApiOperation({ summary: '공개 여행 목록(비인증 가능, visibility=public + 삭제 안 된 것만 / 토큰을 주면 차단 사용자 제외)' })
  @ApiResponse({ status: 200, type: PublicTripListResponseDto, description: 'page/pageSize 페이지네이션. total 은 count 비용 때문에 내려주지 않는다 — hasNext 로 다음 페이지 유무를 판단할 것' })
  @Get()
  list(@Query() query: ListPublicTripsQueryDto, @CurrentUser() u?: AuthUser) {
    return this.trips.listPublic(query, u?.id);
  }

  @ApiOperation({ summary: '공개 여행 상세(비인증 가능) — private/friends/삭제된 여행은 404. 토큰을 주면 차단한 작성자의 여행도 404' })
  @ApiParam({ name: 'id', description: '여행 id' })
  @ApiResponse({ status: 200, type: PublicTripDetailDto })
  @ApiResponse({ status: 404, description: '비공개·삭제됐거나, (로그인 시) 상호 차단한 작성자의 여행(존재 노출 방지 — 이유 구분 안 함)', type: ErrorResponseDto })
  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number, @CurrentUser() u?: AuthUser) {
    return this.trips.getPublic(BigInt(id), u?.id);
  }

  @ApiOperation({
    summary: '공개 여행의 일자별 코스(비인증 가능) — 소유자 전용 GET /trips/:id/daily-course 의 공개 대응',
    description:
      '남의 다이어리에서는 소유자 라우트가 404 라 일자별 경로를 그릴 수 없었다. 응답 모양은 소유자 ' +
      '라우트와 같은 **dayNumber 키 맵**이지만(예: { "1": [...], "2": [...] }), 내부 컬럼은 빠진다 — ' +
      '코스 행 PK·tripId·createdAt·updatedAt 은 나가지 않는다. 코스가 없으면 빈 객체 {}. ' +
      '각 지점의 사진은 GET /public/trips/:id 의 items 를 tripItemId 로 조인해서 쓸 것.',
  })
  @ApiResponse({
    status: 200,
    description: 'dayNumber 를 키로 하는 맵. day 를 지정하면 그 일자 키 하나만 담겨 온다.',
    schema: {
      type: 'object',
      additionalProperties: { type: 'array', items: { $ref: getSchemaPath(PublicDailyCourseItemDto) } },
    },
  })
  @ApiResponse({ status: 404, description: '비공개·미완성·삭제·숨김이거나, (로그인 시) 차단한 작성자의 여행 — 상세와 같은 판정', type: ErrorResponseDto })
  @ApiExtraModels(PublicDailyCourseItemDto)
  @ApiParam({ name: 'id', description: '여행 id' })
  @Get(':id/daily-course')
  dailyCourse(
    @Param('id', ParseIntPipe) id: number,
    @Query() query: GetDailyCourseQueryDto,
    @CurrentUser() u?: AuthUser,
  ) {
    return this.trips.getPublicDailyCourse(BigInt(id), u?.id, query.day);
  }
}
