import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { CreateCommentDto, ListCommentsDto, ListSavedTripsQueryDto, SavePlaceDto } from './dto/social.dto';
import { SocialService } from './social.service';
import { DeletedResponseDto } from '../../common/dto/deleted-response.dto';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { CommentDto, CommentsListResponseDto, LikedDiaryListResponseDto,
  SavedDiaryListResponseDto, SavedPlaceItemDto, SavePlaceResponseDto, SaveTripResponseDto, ToggleLikeResponseDto } from './dto/social-response.dto';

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
    return this.social.listComments(u.id, BigInt(id), q.page, q.pageSize);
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

  // ── 다이어리 저장(북마크) ──
  @ApiOperation({
    summary: '다이어리 저장(북마크) — 멱등',
    description:
      '좋아요(POST /trips/{id}/likes)와 다른 개념이다 — 좋아요는 공개 반응, 저장은 개인 북마크다. ' +
      '공개·완성된 다이어리만 저장할 수 있고, 그 외에는 존재를 숨기기 위해 404를 준다.',
  })
  @ApiParam({ name: 'id', description: '저장할 다이어리(여행) id' })
  @ApiResponse({ status: 201, type: SaveTripResponseDto })
  @ApiResponse({ status: 404, description: 'NOT_FOUND — 없거나, 비공개·미완성·삭제된 다이어리', type: ErrorResponseDto })
  @Post('trips/:id/saves')
  saveTrip(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.social.saveTrip(u.id, BigInt(id));
  }

  @ApiOperation({ summary: '다이어리 저장 해제 — 멱등(저장돼 있지 않아도 200)' })
  @ApiParam({ name: 'id', description: '저장 해제할 다이어리(여행) id' })
  @ApiResponse({ status: 200, type: DeletedResponseDto })
  @Delete('trips/:id/saves')
  unsaveTrip(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.social.unsaveTrip(u.id, BigInt(id));
  }

  @ApiOperation({
    summary: '내가 저장한 다이어리 목록(저장한 순서)',
    description:
      '⚠️ 저장한 뒤 비공개로 바뀌거나 삭제·미완성으로 회귀한 다이어리는 목록에서 빠진다. ' +
      '저장 레코드 자체는 남아 있어서 다시 공개되면 목록에 돌아온다.',
  })
  @ApiResponse({ status: 200, type: SavedDiaryListResponseDto })
  @Get('saves/trips')
  listSavedTrips(@CurrentUser() u: AuthUser, @Query() q: ListSavedTripsQueryDto) {
    return this.social.listSavedTrips(u.id, q.page, q.pageSize);
  }

  @ApiOperation({
    summary: '내가 좋아요한 다이어리 목록(좋아요 누른 순서)',
    description:
      '⚠️ 좋아요한 뒤 비공개로 바뀌거나 삭제·미완성으로 회귀한 다이어리는 목록에서 빠진다. ' +
      '좋아요 레코드 자체는 남아 있어서 다시 공개되면 목록에 돌아온다(저장 목록과 동일 규칙). ' +
      '정렬은 좋아요를 누른 시각 기준 최신순이며, total 은 내지 않는다(hasNext 로 다음 페이지 유무만 판정).',
  })
  @ApiResponse({ status: 200, type: LikedDiaryListResponseDto })
  @Get('likes/trips')
  listLikedTrips(@CurrentUser() u: AuthUser, @Query() q: ListSavedTripsQueryDto) {
    return this.social.listLikedTrips(u.id, q.page, q.pageSize);
  }

  @ApiOperation({ summary: '장소 찜 해제' })
  @ApiResponse({ status: 200, type: DeletedResponseDto })
  @ApiParam({ name: 'contentId', description: '찜 해제할 장소의 TourAPI contentId' })
  @Delete('saves/:contentId')
  unsave(@CurrentUser() u: AuthUser, @Param('contentId') contentId: string) {
    return this.social.unsave(u.id, contentId);
  }
}
