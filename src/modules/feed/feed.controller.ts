import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { FeedQueryDto } from './dto/feed.dto';
import { FeedService } from './feed.service';

// /api/v1/feed/*  (인증 필요)
@ApiTags('feed')
@ApiBearerAuth('access-token')
@Controller('feed')
@UseGuards(JwtAuthGuard)
export class FeedController {
  constructor(private readonly feed: FeedService) {}

  @Get('me')
  me(@CurrentUser() u: AuthUser, @Query() q: FeedQueryDto) {
    return this.feed.me(u.id, q.page ?? 1, q.limit ?? 20);
  }

  @Get('public')
  publicFeed(@CurrentUser() u: AuthUser, @Query() q: FeedQueryDto) {
    return this.feed.publicFeed(u.id, { page: q.page, limit: q.limit, area: q.area });
  }
}
