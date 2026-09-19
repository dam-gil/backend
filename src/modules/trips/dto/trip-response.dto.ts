import { ApiProperty } from '@nestjs/swagger';

export class TripDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: '1' }) userId!: string;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty() startedAt!: string;
  @ApiProperty({ nullable: true }) endedAt!: string | null;
  @ApiProperty({ example: 'private', description: 'private | public' }) visibility!: string;
  @ApiProperty({ nullable: true }) areaCode!: number | null;
  @ApiProperty({ nullable: true, example: null }) coverMediaId!: string | null;
  @ApiProperty({ nullable: true }) publishedAt!: string | null;
  @ApiProperty() likeCount!: number;
  @ApiProperty() commentCount!: number;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ example: 'recording', description: 'recording | editing | completed' }) status!: string;
  @ApiProperty({ nullable: true, description: '여행 기간(날짜만) — startedAt(액션 타임스탬프)과 별개' }) startDate!: string | null;
  @ApiProperty({ nullable: true }) endDate!: string | null;
  @ApiProperty({ nullable: true, description: 'TR-BE-010 — 표지 제목 폰트' }) coverTitleFont!: string | null;
  @ApiProperty({ nullable: true, type: Object, description: 'TR-BE-010 — 표지 스티커 레이아웃(자유 JSON)' }) coverStickerLayout!: Record<string, unknown> | null;
  @ApiProperty({ description: 'MP-BE-003 — Trip 자체 필드 변경 시점(+편집 캔버스 autosave 시점도 반영, 하위 항목 전부는 아님)' }) updatedAt!: string;
}

// MP-BE-003 흡수(P2) — 내 다이어리 목록 1건(8필드: id·coverThumbUrl·title·regionName·startDate/endDate·editStatus·visibility·updatedAt)
export class TripListItemDto extends TripDto {
  @ApiProperty({ nullable: true, description: 'SIDO_SEED(areaCode→시도명) 매핑값, 없으면 null' }) regionName!: string | null;
  @ApiProperty({ nullable: true, description: '대표이미지 썸네일(200px) presigned URL — 006 접근제어 유지, 없으면 null' }) coverThumbUrl!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      '배경 표지(coverMediaId)의 list(480px) presigned URL. 영상이면 원본 URL. 없으면 null. ' +
      '⚠️ 이 목록은 비공개·초안까지 나오는 소유자 전용이라 TTL 300초 + Cache-Control: private 이다(공개 경로의 3600/public 과 다름).',
  })
  coverUrl!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      '프론트가 합성해 올린 완성 표지(renderedCoverMediaId)의 list(480px) presigned URL. 없으면 null. ' +
      '표지 선택 우선순위: renderedCoverUrl ?? coverUrl ?? coverThumbUrl. coverUrl 과 같은 비공개 TTL/Cache-Control.',
  })
  renderedCoverUrl!: string | null;
  @ApiProperty({ example: 'DRAFT', description: 'DRAFT | COMPLETED — Trip.status 매핑값(저장 필드 아님, P1과 동일)' }) editStatus!: string;
}

export class TripListResponseDto {
  @ApiProperty({ type: [TripListItemDto] }) items!: TripListItemDto[];
  @ApiProperty({ example: 1, description: '1부터 시작하는 현재 페이지' }) page!: number;
  @ApiProperty({ example: 20, description: '요청한 페이지당 개수' }) pageSize!: number;
  @ApiProperty({ description: '다음 페이지 존재 여부' }) hasNext!: boolean;
  @ApiProperty({ description: '전체 개수 — 내 다이어리는 개수 표시에 쓰므로 항상 내려준다' }) total!: number;
}

export class TripItemDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: '1' }) tripId!: string;
  @ApiProperty({ example: 'photo', description: 'photo | video' }) kind!: string;
  @ApiProperty() capturedAt!: string;
  @ApiProperty({ nullable: true }) lat!: number | null;
  @ApiProperty({ nullable: true }) lng!: number | null;
  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ nullable: true, description: '좌표 기반 자동 매칭된 PlaceCache contentId(TR-BE-005)' }) placeContentId!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ description: '수동 재정렬용 순번(TR-DATA-003) — capturedAt과 별개' }) order!: number;
  @ApiProperty({ nullable: true, description: 'TR-DATA-004 — 연결된 Media id(기존 /media/upload-url 플로우로 ready 처리된 것만)' }) mediaId!: string | null;
  @ApiProperty({ nullable: true, description: 'TR-BE-006 — 사용자가 직접 확정한 장소(placeContentId=자동매칭과 별개)' }) confirmedPlaceContentId!: string | null;
  @ApiProperty({ description: 'TR-BE-006 — 사용자가 위치를 직접 수정했는지' }) isManuallyEdited!: boolean;

  @ApiProperty({
    nullable: true,
    description:
      '표시용 장소명(2026-09-19 추가). 확정 장소(confirmedPlaceContentId) 우선, 없으면 자동매칭(placeContentId) 기준. ' +
      'place_cache 에 아직 없는 장소면 null — 예전엔 id(`kakao_…`)만 나가서 앱이 "장소 미지정"으로 그렸다.',
  })
  placeName!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      '이 기록 사진/영상의 presigned URL(detail 1080px). **소유자 전용 응답이라 TTL 300초 + Cache-Control: private** ' +
      '(공개 경로의 3600/public 과 다름). 미디어가 없거나 아직 ready 가 아니면 null.',
  })
  mediaUrl!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      '일자(1부터). trip_daily_courses 에서 가져온다 — 예전엔 /trips/{id}/daily-course 를 따로 불러 합쳐야 했다. ' +
      '코스에 아직 반영되지 않은 기록(장소 미확정 등)은 null.',
  })
  dayNumber!: number | null;

  @ApiProperty({ nullable: true, description: '같은 일자 안에서의 방문 순서(1부터). dayNumber 와 함께 온다' })
  visitOrder!: number | null;
}

export class TripTimelineResponseDto extends TripDto {
  @ApiProperty({ type: [TripItemDto] })
  items!: TripItemDto[];
  @ApiProperty({
    type: [String],
    example: ['sgg:1_1', 'sido:1'],
    description:
      'canonical Region id 목록(`sido:N` / `sgg:N_M`). **확정된 기록 장소의 주소에서 서버가 도출**하며 ' +
      '위치확정·게시 시점에 재계산된다(누적이 아니라 교체) — 장소를 바꾸거나 빼면 그 지역도 자동으로 사라진다. ' +
      'sgg 와 그 부모 sido 가 **둘 다** 담긴다(지역 검색이 정확일치라 상위 지역 검색에도 걸리게 하기 위함). ' +
      '주소에서 지역을 못 찾은 장소는 건너뛴다(추측하지 않는다).',
  })
  regionIds!: string[];
}

export class MatchedPlaceDto {
  @ApiProperty() contentId!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ description: '기록 좌표로부터의 거리(m)' }) dist!: string;
}

export class AddTripItemResponseDto extends TripItemDto {
  @ApiProperty({ type: MatchedPlaceDto, nullable: true, description: 'lat/lng 로 300m 내 자동 매칭된 장소(PlaceCache 기준, 없으면 null)' })
  matchedPlace!: MatchedPlaceDto | null;
}

// TR-BE-011 흡수(P5) — 장소별 꾸미기(원본 미디어와 분리 저장). MP-BE 흡수(P1) 이후 legacy —
// 신규 편집 기능은 DiaryEditorState(아래) 사용, 얘는 기록 1개 단위 옛 꾸미기 그대로 유지.
export class TripItemDecorationDto {
  @ApiProperty({ example: '1' }) tripItemId!: string;
  @ApiProperty({ nullable: true }) textContent!: string | null;
  @ApiProperty({ nullable: true }) font!: string | null;
  @ApiProperty({ nullable: true, type: Object }) stickerLayout!: Record<string, unknown> | null;
  @ApiProperty() updatedAt!: string;
}

// MP-BE-005/006/008/017 흡수(P1) — 일자별 편집 캔버스(canonical). TripItemDecoration과 공존(대체 아님).
export class DiaryEditorStateDto {
  @ApiProperty() dayNumber!: number;
  @ApiProperty({ type: Object, description: '{ objects: EditorObject[] } — TEXT/STICKER/IMAGE' }) editorState!: Record<string, unknown>;
  @ApiProperty({ description: '낙관적 동시성 버전 — 다음 autosave 요청에 그대로 실어야 함' }) revision!: number;
  @ApiProperty() updatedAt!: string;
}

export class AutosaveEditorStateResponseDto {
  @ApiProperty() dayNumber!: number;
  @ApiProperty() revision!: number;
  @ApiProperty() updatedAt!: string;
}

export class DiaryEditorStateListResponseDto {
  @ApiProperty({ example: 'DRAFT', description: 'DRAFT | COMPLETED — Trip.status 매핑값(저장 필드 아님, MP-BE-005)' })
  editStatus!: string;
  @ApiProperty({ type: [DiaryEditorStateDto] })
  days!: DiaryEditorStateDto[];
}

// ── TR-BE-013 — 공개 여행 조회(비인증) 응답. **문서 전용**(런타임 미사용) ────────────
// 실제 직렬화는 public-trip.serialization.ts 의 화이트리스트가 결정한다 — 여기 DTO 는 그걸
// 그대로 기술할 뿐이므로, 화이트리스트를 고치면 이 DTO 도 같이 고쳐야 한다.
// TripDto 를 상속하지 않는다: TripDto 는 내 다이어리(인증) 응답이라 공개 응답에 없는
// visibility·status·updatedAt 등을 갖고 있어서, 상속하면 문서가 다시 실제와 어긋난다.
export class PublicTripDto {
  @ApiProperty({ example: '1' }) id!: string;

  @ApiProperty({ example: '1', description: '작성자 id — GET /search/users 가 쓰는 공개 식별자와 같은 공간' })
  userId!: string;

  @ApiProperty({ nullable: true, description: '작성자 닉네임(조회 실패 시 null)' })
  authorNickname!: string | null;

  @ApiProperty({ nullable: true }) title!: string | null;

  @ApiProperty({ description: '기록을 시작한 액션 시각(자동). 여행 "기간"인 startDate 와 다른 값이다' })
  startedAt!: string;

  @ApiProperty({ nullable: true, description: '기록을 종료한 액션 시각(자동)' })
  endedAt!: string | null;

  @ApiProperty({ nullable: true, description: 'TourAPI 시도 코드' }) areaCode!: number | null;

  @ApiProperty({ nullable: true, description: '공개 게시 시각 — 공개 다이어리의 "게시일" 정본' })
  publishedAt!: string | null;

  @ApiProperty() likeCount!: number;
  @ApiProperty() commentCount!: number;

  @ApiProperty({ nullable: true, description: '사용자가 입력한 여행 기간 시작일(날짜만). 미입력이면 null' })
  startDate!: string | null;

  @ApiProperty({ nullable: true, description: '여행 기간 종료일(날짜만)' }) endDate!: string | null;

  @ApiProperty({ nullable: true, description: 'TR-BE-010 — 표지 제목 폰트' }) coverTitleFont!: string | null;

  @ApiProperty({ nullable: true, type: Object, description: 'TR-BE-010 — 표지 스티커 레이아웃(자유 JSON)' })
  coverStickerLayout!: Record<string, unknown> | null;

  @ApiProperty({ nullable: true, description: '표지 배경 사진 presigned URL(원본, 공개 TTL). 표지가 없거나 인코딩 미완이면 null' })
  coverUrl!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      '표지 꾸미기 결과 스냅샷의 presigned URL — 목록은 list(480px), 상세는 detail(1080px) 파생본. ' +
      '스냅샷이 없으면 null 이므로 coverUrl 로 폴백할 것. coverUrl 은 배경 원본 그대로라 이 값과 역할이 다르다.',
  })
  renderedCoverUrl!: string | null;
}

/** 공개 여행 상세의 기록 1건 — 내부 편집 필드(clientKey·isExcluded 등)는 나가지 않는다. */
export class PublicTripItemDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: 'photo', description: 'photo | video' }) kind!: string;
  @ApiProperty() capturedAt!: string;
  @ApiProperty({ nullable: true }) lat!: number | null;
  @ApiProperty({ nullable: true }) lng!: number | null;
  @ApiProperty({ nullable: true }) note!: string | null;
  @ApiProperty({ nullable: true, description: '좌표 기반 자동 매칭된 PlaceCache contentId' })
  placeContentId!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      '표시용 장소명(2026-09-19 추가). place_cache 에 없으면 null(추측하지 않는다). ' +
      '⚠️ 위 placeContentId 는 **확정 장소가 있으면 그 값**으로 채워 내려간다 — 사용자가 위치를 확정하면 ' +
      '자동매칭 컬럼은 null 로 남기 때문이다. 확정 여부 자체(confirmedPlaceContentId·isManuallyEdited)는 ' +
      '내부 편집 상태라 공개 응답에 넣지 않는다.',
  })
  placeName!: string | null;

  @ApiProperty({
    nullable: true,
    description:
      '여행 n일차(1부터, 2026-09-20 추가). 예전엔 공개 응답에 일자가 아예 없었고 소유자 전용 ' +
      '/trips/{id}/daily-course 는 남의 다이어리면 404 라, 뷰어가 일자를 알 방법이 없어 모든 기록이 ' +
      '1일차로 뭉쳐 보였다. 위치 미확정 기록이나 startDate 없는 다이어리는 null(추측하지 않는다).',
  })
  dayNumber!: number | null;

  @ApiProperty({ nullable: true, description: '같은 일자 안에서의 방문 순서(1부터). dayNumber 와 함께 온다' })
  visitOrder!: number | null;

  @ApiProperty({ description: '수동 재정렬용 순번(capturedAt 과 별개)' }) order!: number;
  @ApiProperty({ nullable: true, description: '연결된 Media id(ready 인 것만)' }) mediaId!: string | null;
  @ApiProperty({ nullable: true, description: '원본 미디어 presigned URL(공개 TTL). 없으면 null' })
  mediaUrl!: string | null;
  @ApiProperty({ nullable: true, description: '썸네일 presigned URL. 없으면 null' }) thumbUrl!: string | null;
}

/**
 * 공개 일자별 코스의 지점 1건 — `GET /public/trips/:id/daily-course`.
 *
 * 소유자용 `TripDailyCourseItemDto` 와 **의도적으로 다르다**: 코스 행 PK(`id`)·`tripId`·
 * `createdAt`·`updatedAt` 은 공개에 필요 없어서 빠졌다(PUBLIC_DAILY_COURSE_SELECT 참고).
 * 사진은 여기 싣지 않는다 — `GET /public/trips/:id` 의 items 를 `tripItemId` 로 조인하면 된다.
 */
export class PublicDailyCourseItemDto {
  @ApiProperty({ example: 1, description: '여행 n일차' }) dayNumber!: number;
  @ApiProperty({ example: 1, description: '같은 일자 내 방문 순서' }) visitOrder!: number;
  @ApiProperty({ nullable: true, description: '연결된 공개 기록(items[].id)과 잇는 조인 키' })
  tripItemId!: string | null;
  @ApiProperty({ nullable: true, description: '장소 contentId — 공개 items 의 placeContentId 와 같은 값(확정 장소 우선)' })
  placeContentId!: string | null;
  @ApiProperty({ nullable: true, description: '장소명 스냅샷 — 원본 장소가 바뀌어도 당시 이름을 유지' })
  placeNameSnapshot!: string | null;
  @ApiProperty({ nullable: true }) lat!: number | null;
  @ApiProperty({ nullable: true }) lng!: number | null;
}

/**
 * 공개 여행 **목록** 응답 — 표준 페이지네이션 래퍼.
 * ⚠️ total 이 없다: 비인증 공개 목록이라 매 요청 count() 를 도는 비용을 피하려고
 * `take: pageSize + 1` 로 hasNext 만 판정한다(공통 유틸 paginateLookahead).
 */
export class PublicTripListResponseDto {
  @ApiProperty({ type: [PublicTripDto] }) items!: PublicTripDto[];
  @ApiProperty({ example: 1, description: '1부터 시작하는 현재 페이지' }) page!: number;
  @ApiProperty({ example: 20, description: '요청한 페이지당 개수(최대 50)' }) pageSize!: number;
  @ApiProperty({ description: '다음 페이지 존재 여부' }) hasNext!: boolean;
}

/** 공개 상세의 일자별 꾸미기 — objects shape 은 GET /trips/{id}/editor 와 동일(+IMAGE 의 mediaUrl). */
export class PublicEditorDayDto {
  @ApiProperty({ example: 1, description: '일자(1부터)' }) dayNumber!: number;
  @ApiProperty({
    type: Object,
    description:
      '`{ objects: [...] }`. 객체는 TEXT/STICKER/IMAGE 구분 유니온이며 TEXT 는 color(#RRGGBB|#RRGGBBAA)를 가질 수 있다. ' +
      'IMAGE 객체에는 공개 presigned `mediaUrl` 이 더해진다(작성자 소유·ready 가 아니면 null) — ' +
      'items[] 에 없는 미디어도 있어 프론트가 items 크로스참조에 의존하면 안 된다.',
  })
  editorState!: Record<string, unknown>;
}

/** 공개 여행 상세 — 목록 필드 + 타임라인 항목·지역·본문 꾸미기. 응답은 배열이 아니라 단일 객체다. */
export class PublicTripDetailDto extends PublicTripDto {
  @ApiProperty({ type: [PublicTripItemDto], description: '제외된 기록(isExcluded)은 빠진 상태로 온다' })
  items!: PublicTripItemDto[];

  @ApiProperty({
    type: [String],
    example: ['sgg:1_1', 'sido:1'],
    description:
      'canonical Region id 목록(`sido:N` / `sgg:N_M`). **확정된 기록 장소의 주소에서 서버가 도출**하며 ' +
      '위치확정·게시 시점에 재계산된다(누적이 아니라 교체) — 장소를 바꾸거나 빼면 그 지역도 자동으로 사라진다. ' +
      'sgg 와 그 부모 sido 가 **둘 다** 담긴다(지역 검색이 정확일치라 상위 지역 검색에도 걸리게 하기 위함). ' +
      '주소에서 지역을 못 찾은 장소는 건너뛴다(추측하지 않는다).',
  })
  regionIds!: string[];

  @ApiProperty({
    type: [PublicEditorDayDto],
    description:
      '일자별 본문 꾸미기(안쪽 페이지). 꾸미기가 없으면 빈 배열. 게시된 다이어리는 편집이 잠겨 있어 ' +
      '(완료 상태에선 autosave 가 409) 여기 실리는 내용은 게시 시점에 고정된 것이다. ' +
      'revision·updatedAt 은 내부 편집 상태라 공개하지 않는다.',
  })
  editorDays!: PublicEditorDayDto[];
}

/** 일자별 코스 1건. GET /trips/{id}/daily-course 는 이 객체들의 배열을 dayNumber 키로 묶어 반환한다. */
export class TripDailyCourseItemDto {
  @ApiProperty({ example: '1' }) id!: string;
  @ApiProperty({ example: '1' }) tripId!: string;
  @ApiProperty({ example: 1, description: '여행 n일차' }) dayNumber!: number;
  @ApiProperty({ nullable: true, example: null, description: '이 코스 지점과 연결된 기록(TripItem) id. 수동 추가면 null' })
  tripItemId!: string | null;
  @ApiProperty({ nullable: true, description: '연결된 PlaceCache contentId' }) placeContentId!: string | null;
  @ApiProperty({ nullable: true, description: '장소명 스냅샷 — 원본 장소가 바뀌어도 당시 이름을 유지' })
  placeNameSnapshot!: string | null;
  @ApiProperty({ example: 1, description: '같은 일자 내 방문 순서' }) visitOrder!: number;
  @ApiProperty({ nullable: true }) lat!: number | null;
  @ApiProperty({ nullable: true }) lng!: number | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

