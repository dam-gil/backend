import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { FeedQueryDto } from './dto/feed.dto';
import { FeedService } from './feed.service';
import { FeedResponseDto } from './dto/feed-response.dto';

// /api/v1/feed/*  (인증 필요)
@ApiTags('feed')
@ApiBearerAuth('access-token')
@Controller('feed')
@UseGuards(JwtAuthGuard)
export class FeedController {
  constructor(private readonly feed: FeedService) {}

  @ApiOperation({ summary: '내 여행 전체(공개범위 무관), 최근 생성순' })
  @ApiResponse({ status: 200, type: FeedResponseDto })
  @Get('me')
  me(@CurrentUser() u: AuthUser, @Query() q: FeedQueryDto) {
    return this.feed.me(u.id, q.page ?? 1, q.limit ?? 20);
  }

  @ApiOperation({ summary: '공개 피드 — 공개 전환된 여행만, 상호 차단 제외, 최신 공개순(area 로 지역 필터 가능)' })
  @ApiResponse({ status: 200, type: FeedResponseDto })
  @Get('public')
  publicFeed(@CurrentUser() u: AuthUser, @Query() q: FeedQueryDto) {
    return this.feed.publicFeed(u.id, { page: q.page, limit: q.limit, area: q.area });
  }
}
