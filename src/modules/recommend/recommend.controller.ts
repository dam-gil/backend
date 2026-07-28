import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { CreateBehaviorDto, RecommendNowQueryDto, RecommendQueryDto } from './dto/recommend.dto';
import { RecommendService } from './recommend.service';

// /api/v1/recommend*  ·  /behaviors  (인증 필요)
@ApiTags('recommend')
@ApiBearerAuth('access-token')
@Controller()
@UseGuards(JwtAuthGuard)
export class RecommendController {
  constructor(private readonly recommend: RecommendService) {}

  @Get('recommend')
  recommendMain(@CurrentUser() u: AuthUser, @Query() q: RecommendQueryDto) {
    return this.recommend.recommend(u.id, { limit: q.limit, area: q.area, styles: q.styles });
  }

  @Get('recommend/now')
  recommendNow(@CurrentUser() u: AuthUser, @Query() q: RecommendNowQueryDto) {
    return this.recommend.recommendNow(u.id, q.lat, q.lng, { radius: q.radius, limit: q.limit });
  }

  @Post('behaviors')
  behavior(@CurrentUser() u: AuthUser, @Body() dto: CreateBehaviorDto) {
    return this.recommend.logBehavior(u.id, dto.action, dto.contentId, dto.weight ?? 1.0);
  }
}
