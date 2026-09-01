import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ListPublicTripsQueryDto } from './dto/trip.dto';
import { PublicTripDetailDto, PublicTripListResponseDto } from './dto/trip-response.dto';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { TripsService } from './trips.service';

/**
 * TR-BE-013 흡수(P6) — 공개 여행 조회. 인증 불필요(@UseGuards 없음, 클래스 레벨 가드도 없음
 * — TripsController와 별도 컨트롤러로 분리해서 실수로 가드가 섞이는 걸 원천 차단).
 * rate limit은 AppThrottlerGuard가 전역(APP_GUARD)이라 자동 적용 — 비인증 요청은 IP 기준.
 * 실제 경로: /api/v1/public/trips ...
 */
@ApiTags('public-trips')
@Controller('public/trips')
export class PublicTripsController {
  constructor(private readonly trips: TripsService) {}

  @ApiOperation({ summary: '공개 여행 목록(비인증, visibility=public + 삭제 안 된 것만)' })
  @ApiResponse({ status: 200, type: PublicTripListResponseDto, description: 'page/pageSize 페이지네이션. total 은 count 비용 때문에 내려주지 않는다 — hasNext 로 다음 페이지 유무를 판단할 것' })
  @Get()
  list(@Query() query: ListPublicTripsQueryDto) {
    return this.trips.listPublic(query);
  }

  @ApiOperation({ summary: '공개 여행 상세(비인증) — private/friends/삭제된 여행은 404' })
  @ApiParam({ name: 'id', description: '여행 id' })
  @ApiResponse({ status: 200, type: PublicTripDetailDto })
  @ApiResponse({ status: 404, description: '비공개이거나 삭제된 여행(존재 노출 방지 — 이유 구분 안 함)', type: ErrorResponseDto })
  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.trips.getPublic(BigInt(id));
  }
}
