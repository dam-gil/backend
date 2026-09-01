import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { CreateCommentDto, ListCommentsDto, SavePlaceDto } from './dto/social.dto';
import { SocialService } from './social.service';
import { DeletedResponseDto } from '../../common/dto/deleted-response.dto';
import { CommentDto, CommentsListResponseDto, SavedPlaceItemDto, SavePlaceResponseDto, ToggleLikeResponseDto } from './dto/social-response.dto';

// 좋아요·댓글·찜 — 경로가 /trips, /comments, /saves 로 갈려 클래스 프리픽스 없이 메서드별 전체 경로 사용.
@ApiTags('social')
@ApiBearerAuth('access-token')
@Controller()
@UseGuards(JwtAuthGuard)
export class SocialController {
  constructor(private readonly social: SocialService) {}

  // ── 좋아요 ──
  @ApiOperation({ summary: '여행 좋아요 토글(이미 눌렀으면 취소)' })
  @ApiResponse({ status: 201, type: ToggleLikeResponseDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Post('trips/:id/likes')
  toggleLike(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.social.toggleLike(u.id, BigInt(id));
  }

  // ── 댓글 ──
  @ApiOperation({ summary: '여행에 댓글 작성' })
  @ApiResponse({ status: 201, type: CommentDto })
  @ApiParam({ name: 'id', description: '댓글을 달 여행 id' })
  @Post('trips/:id/comments')
  addComment(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: CreateCommentDto) {
    return this.social.addComment(u.id, BigInt(id), dto.body);
  }

  @ApiOperation({ summary: '여행 댓글 목록(오래된순, 차단 사용자 제외)' })
  @ApiResponse({ status: 200, type: CommentsListResponseDto })
  @ApiParam({ name: 'id', description: '여행 id' })
  @Get('trips/:id/comments')
  listComments(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Query() q: ListCommentsDto) {
    return this.social.listComments(u.id, BigInt(id), q.page ?? 1, q.limit ?? 30);
  }

  @ApiOperation({ summary: '댓글 삭제(작성자 본인만, soft delete)' })
  @ApiResponse({ status: 200, type: DeletedResponseDto })
  @ApiParam({ name: 'id', description: '삭제할 댓글 id(작성자 본인만)' })
  @Delete('comments/:id')
  deleteComment(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.social.deleteComment(u.id, BigInt(id));
  }

  // ── 장소 찜 ──
  @ApiOperation({ summary: '장소 찜 추가(멱등)' })
  @ApiResponse({ status: 201, type: SavePlaceResponseDto })
  @Post('saves')
  savePlace(@CurrentUser() u: AuthUser, @Body() dto: SavePlaceDto) {
    return this.social.savePlace(u.id, dto.contentId);
  }

  @ApiOperation({ summary: '내 찜 목록(place_cache 있으면 상세 조인)' })
  @ApiResponse({ status: 200, type: [SavedPlaceItemDto] })
  @Get('saves')
  listSaves(@CurrentUser() u: AuthUser) {
    return this.social.listSaves(u.id);
  }

  @ApiOperation({ summary: '장소 찜 해제' })
  @ApiResponse({ status: 200, type: DeletedResponseDto })
  @ApiParam({ name: 'contentId', description: '찜 해제할 장소의 TourAPI contentId' })
  @Delete('saves/:contentId')
  unsave(@CurrentUser() u: AuthUser, @Param('contentId') contentId: string) {
    return this.social.unsave(u.id, contentId);
  }
}
