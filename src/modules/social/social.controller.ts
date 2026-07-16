import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { CreateCommentDto, ListCommentsDto, SavePlaceDto } from './dto/social.dto';
import { SocialService } from './social.service';

// 좋아요·댓글·찜 — 경로가 /trips, /comments, /saves 로 갈려 클래스 프리픽스 없이 메서드별 전체 경로 사용.
@ApiTags('social')
@ApiBearerAuth('access-token')
@Controller()
@UseGuards(JwtAuthGuard)
export class SocialController {
  constructor(private readonly social: SocialService) {}

  // ── 좋아요 ──
  @Post('trips/:id/likes')
  toggleLike(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.social.toggleLike(u.id, BigInt(id));
  }

  // ── 댓글 ──
  @Post('trips/:id/comments')
  addComment(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: CreateCommentDto) {
    return this.social.addComment(u.id, BigInt(id), dto.body);
  }

  @Get('trips/:id/comments')
  listComments(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Query() q: ListCommentsDto) {
    return this.social.listComments(u.id, BigInt(id), q.page ?? 1, q.limit ?? 30);
  }

  @Delete('comments/:id')
  deleteComment(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.social.deleteComment(u.id, BigInt(id));
  }

  // ── 장소 찜 ──
  @Post('saves')
  savePlace(@CurrentUser() u: AuthUser, @Body() dto: SavePlaceDto) {
    return this.social.savePlace(u.id, dto.contentId);
  }

  @Get('saves')
  listSaves(@CurrentUser() u: AuthUser) {
    return this.social.listSaves(u.id);
  }

  @Delete('saves/:contentId')
  unsave(@CurrentUser() u: AuthUser, @Param('contentId') contentId: string) {
    return this.social.unsave(u.id, contentId);
  }
}
