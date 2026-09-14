import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Put, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiParam, ApiResponse, ApiTags, getSchemaPath } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import {
  AddTripItemDto,
  AutosaveEditorStateDto,
  ChangeTripStatusDto,
  ConfirmItemLocationDto,
  CreateTripDto,
  GetDailyCourseQueryDto,
  ListTripsQueryDto,
  PublishTripDto,
  SetItemDecorationDto,
  SetTripCoverDto,
  UpdateTripDto,
} from './dto/trip.dto';
import { TripsService } from './trips.service';
import { IdempotencyInterceptor } from './idempotency.interceptor';
import { DiaryEditorStateService } from './diary-editor-state.service';
import { DeletedResponseDto } from '../../common/dto/deleted-response.dto';
import {
  AddTripItemResponseDto,
  AutosaveEditorStateResponseDto,
  DiaryEditorStateListResponseDto,
  TripDto,
  TripDailyCourseItemDto,
  TripItemDecorationDto,
  TripItemDto,
  TripListResponseDto,
  TripTimelineResponseDto,
} from './dto/trip-response.dto';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';

// 실제 경로: /api/v1/trips ...  (모두 인증 필요)
@ApiTags('trips')
@ApiBearerAuth('access-token')
@Controller('trips')
@UseGuards(JwtAuthGuard)
export class TripsController {
  constructor(
    private readonly trips: TripsService,
    private readonly editorState: DiaryEditorStateService,
  ) {}

  @ApiOperation({ summary: '여행 시작(visibility=public 이면 즉시 공개 피드에 노출)' })
  @ApiResponse({ status: 201, type: TripDto })
  @Post()
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateTripDto) {
    return this.trips.create(u.id, dto);
  }

  @ApiOperation({
    summary: '내 다이어리 목록(editStatus 필터 + 정렬 + 페이지네이션) — MP-BE-003',
    description: 'sort 기본값 updated(Trip.updatedAt desc), page/pageSize 기본 1/20',
  })
  @ApiResponse({ status: 200, type: TripListResponseDto })
  @Get()
  list(@CurrentUser() u: AuthUser, @Query() query: ListTripsQueryDto) {
    return this.trips.list(u.id, query);
  }

  @ApiOperation({ summary: '여행 타임라인(여행 정보 + 기록 목록, 촬영시각순)' })
  @ApiResponse({ status: 200, type: TripTimelineResponseDto })
  @ApiResponse({ status: 404, description: '없는 여행이거나 다른 사용자의 여행', type: ErrorResponseDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Get(':id')
  timeline(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.trips.timeline(u.id, BigInt(id));
  }

  @ApiOperation({ summary: '여행 종료(endedAt 기록)' })
  @ApiResponse({ status: 200, type: TripDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Patch(':id/end')
  end(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.trips.end(u.id, BigInt(id));
  }

  @ApiOperation({ summary: '여행 상태 전이(RECORDING↔EDITING→COMPLETED)' })
  @ApiResponse({ status: 200, type: TripDto })
  @ApiResponse({ status: 409, description: '허용되지 않는 상태 전이', type: ErrorResponseDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Patch(':id/status')
  changeStatus(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ChangeTripStatusDto) {
    return this.trips.changeStatus(u.id, BigInt(id), dto);
  }

  @ApiOperation({
    summary: '여행 정보 수정(제목·공개범위)',
    description:
      'visibility 변경은 서버에서 즉시 반영된다 — private 로 바꾸면 publishedAt 도 함께 비워져서 ' +
      '다음 조회부터 공개 피드·공개 목록·검색에서 빠진다(서버측 캐시 없음). ' +
      '변경 후에도 한동안 노출된다면 클라이언트 캐시이므로 그쪽 무효화가 필요하다. ' +
      '응답에는 갱신된 값이 그대로 실린다.',
  })
  @ApiResponse({ status: 200, type: TripDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Put(':id')
  update(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateTripDto) {
    return this.trips.update(u.id, BigInt(id), dto);
  }

  @ApiOperation({
    summary: '원자적 게시(공개범위 선택 + 완료 전환을 한 번에) — MP-BE-013/014',
    description: '게시 전 참조 미디어(표지·기록·편집 캔버스) ready 검증, 실패 시 전부 무변경(트랜잭션 롤백)',
  })
  @ApiResponse({ status: 200, type: TripDto })
  @ApiResponse({ status: 409, description: 'INVALID_STATUS_TRANSITION | PUBLISH_VALIDATION_FAILED(detail.issues)', type: ErrorResponseDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Patch(':id/publish')
  publish(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: PublishTripDto) {
    return this.trips.publish(u.id, BigInt(id), dto);
  }

  @ApiOperation({ summary: '여행 삭제(소프트 삭제 — 기록은 유지, 삭제 후 본인에게도 404)' })
  @ApiResponse({ status: 200, type: DeletedResponseDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Delete(':id')
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.trips.remove(u.id, BigInt(id));
  }

  @ApiOperation({
    summary: '여행 기록 추가(사진/영상 메타 — lat/lng 있으면 300m 내 장소 자동매칭, PlaceCache 참조)',
    description: 'TR-BE-014 — Idempotency-Key 헤더 지원(재시도 시 첫 응답 그대로 재반환) + clientKey로 DB레벨 중복 방지',
  })
  @ApiResponse({ status: 201, type: AddTripItemResponseDto })
  @UseInterceptors(IdempotencyInterceptor)
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Post(':id/items')
  addItem(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AddTripItemDto) {
    return this.trips.addItem(u.id, BigInt(id), dto);
  }

  @ApiOperation({ summary: '기록 촬영 위치 수정(사용자 직접 확정 — 자동매칭 결과와 별개로 기록됨)' })
  @ApiResponse({ status: 200, type: TripItemDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @ApiParam({ name: 'itemId', description: '여행 안의 기록(TripItem) id' })
  @Patch(':id/items/:itemId/location')
  confirmItemLocation(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('itemId', ParseIntPipe) itemId: number,
    @Body() dto: ConfirmItemLocationDto,
  ) {
    return this.trips.confirmItemLocation(u.id, BigInt(id), BigInt(itemId), dto);
  }

  @ApiOperation({ summary: '여행 기록 삭제(위치정보 포함 삭제)' })
  @ApiResponse({ status: 200, type: DeletedResponseDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @ApiParam({ name: 'itemId', description: '여행 안의 기록(TripItem) id' })
  @Delete(':id/items/:itemId')
  removeItem(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('itemId', ParseIntPipe) itemId: number,
  ) {
    return this.trips.removeItem(u.id, BigInt(id), BigInt(itemId));
  }

  @ApiOperation({ summary: '여행 표지 저장(표지 미디어 + 제목 폰트 + 스티커 레이아웃)' })
  @ApiResponse({ status: 200, type: TripDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Put(':id/cover')
  setCover(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: SetTripCoverDto) {
    return this.trips.setCover(u.id, BigInt(id), dto);
  }

  @ApiOperation({ summary: '[레거시] 장소별 꾸미기 저장(원본 미디어와 분리 저장) — 신규 편집 캔버스는 :id/editor 참고' })
  @ApiResponse({ status: 200, type: TripItemDecorationDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @ApiParam({ name: 'itemId', description: '여행 안의 기록(TripItem) id' })
  @Put(':id/items/:itemId/decoration')
  setItemDecoration(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('itemId', ParseIntPipe) itemId: number,
    @Body() dto: SetItemDecorationDto,
  ) {
    return this.trips.setItemDecoration(u.id, BigInt(id), BigInt(itemId), dto);
  }

  @ApiOperation({ summary: '[레거시] 장소별 꾸미기 조회(재진입 시 편집 상태 복원, 없으면 null) — 신규 편집 캔버스는 :id/editor 참고' })
  @ApiResponse({ status: 200, type: TripItemDecorationDto, description: '꾸민 적 없으면 null' })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @ApiParam({ name: 'itemId', description: '여행 안의 기록(TripItem) id' })
  @Get(':id/items/:itemId/decoration')
  getItemDecoration(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('itemId', ParseIntPipe) itemId: number,
  ) {
    return this.trips.getItemDecoration(u.id, BigInt(id), BigInt(itemId));
  }

  @ApiOperation({ summary: '일자별 코스 조회(day 미지정 시 전체 일자, day_number별 그룹)' })
  @ApiResponse({
    status: 200,
    description:
      'dayNumber 를 키로 하는 맵이다(배열 아님) — 예: { "1": [...], "2": [...] }. ' +
      'day 를 지정하면 그 일자 키 하나만 담겨 온다. 코스가 없으면 빈 객체 {}.',
    schema: {
      type: 'object',
      additionalProperties: { type: 'array', items: { $ref: getSchemaPath(TripDailyCourseItemDto) } },
    },
  })
  @ApiExtraModels(TripDailyCourseItemDto)
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Get(':id/daily-course')
  getDailyCourse(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Query() query: GetDailyCourseQueryDto) {
    return this.trips.getDailyCourse(u.id, BigInt(id), query.day);
  }

  @ApiOperation({
    summary: '일자별 편집 캔버스 조회(재진입 시 복원 + 현재 편집 가능여부) — canonical, decoration 대체(MP-BE-005)',
    description: 'editStatus는 Trip.status 매핑값(DRAFT|COMPLETED)이며 저장 필드가 아니라 요청 시점 계산값',
  })
  @ApiResponse({ status: 200, type: DiaryEditorStateListResponseDto })
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Get(':id/editor')
  getEditorState(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.editorState.list(u.id, BigInt(id));
  }

  @ApiOperation({
    summary: '일자별 편집 캔버스 자동저장(revision 낙관적 동시성 + Idempotency-Key 중복방지) — MP-BE-006/017',
    description: '오래된 revision으로 저장 시도·완료된 다이어리 저장 시도는 409 (detail.serverRevision 포함)',
  })
  @ApiResponse({ status: 200, type: AutosaveEditorStateResponseDto })
  @ApiResponse({ status: 409, description: 'EDITOR_STATE_CONFLICT(오래된 revision) | DIARY_COMPLETED(완료된 다이어리)', type: ErrorResponseDto })
  @HttpCode(HttpStatus.OK) // 자원 생성이 아니라 멱등 upsert 성격 — 201 대신 200(설계 계약 그대로)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiParam({ name: 'id', description: '여행(다이어리) id' })
  @Post(':id/editor/autosave')
  autosaveEditorState(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AutosaveEditorStateDto) {
    return this.editorState.autosave(u.id, BigInt(id), dto);
  }
}
