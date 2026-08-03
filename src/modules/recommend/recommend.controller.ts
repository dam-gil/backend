import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { EXPENSIVE_BURST_LIMIT, EXPENSIVE_BURST_TTL_MS, EXPENSIVE_LIMIT, EXPENSIVE_TTL_MS } from '../../common/throttling/throttle.config';
import { CreateBehaviorDto, RecommendNowQueryDto, RecommendQueryDto } from './dto/recommend.dto';
import { RecommendService } from './recommend.service';

// /api/v1/recommend*  ·  /behaviors  (인증 필요)
@ApiTags('recommend')
@ApiBearerAuth('access-token')
@Controller()
@UseGuards(JwtAuthGuard)
export class RecommendController {
  constructor(private readonly recommend: RecommendService) {}

  // AI-SRV-013 — 추천도 TourAPI(+blank 시 축제)를 유발하는 비용 유발 엔드포인트라 일반보다 빡빡하게.
  @Throttle({
    default: { limit: EXPENSIVE_LIMIT, ttl: EXPENSIVE_TTL_MS },
    burst: { limit: EXPENSIVE_BURST_LIMIT, ttl: EXPENSIVE_BURST_TTL_MS },
  })
  @Get('recommend')
  recommendMain(@CurrentUser() u: AuthUser, @Query() q: RecommendQueryDto) {
    return this.recommend.recommend(u.id, { limit: q.limit, area: q.area, styles: q.styles });
  }

  @Throttle({
    default: { limit: EXPENSIVE_LIMIT, ttl: EXPENSIVE_TTL_MS },
    burst: { limit: EXPENSIVE_BURST_LIMIT, ttl: EXPENSIVE_BURST_TTL_MS },
  })
  @Get('recommend/now')
  recommendNow(@CurrentUser() u: AuthUser, @Query() q: RecommendNowQueryDto) {
    return this.recommend.recommendNow(u.id, q.lat, q.lng, { radius: q.radius, limit: q.limit });
  }

  @Post('behaviors')
  behavior(@CurrentUser() u: AuthUser, @Body() dto: CreateBehaviorDto) {
    return this.recommend.logBehavior(u.id, dto.action, dto.contentId, dto.weight ?? 1.0);
  }
}
