import { ApiProperty } from '@nestjs/swagger';
import { PlaceCourseRefDto, PlaceRelatedDto } from './place-response.dto';

/**
 * 축제/행사(TourAPI contentTypeId=15) 응답 문서화 전용 DTO.
 *
 * ⚠️ 이 DTO들은 **응답 구조를 바꾸지 않는다** — 기존 `/places/:contentId?contentTypeId=15` 가 이미
 * 내려주던 TourAPI 원본 필드를 Swagger/타입으로 "설명"만 한다(프론트가 TourAPI 문서를 따로 안 봐도
 * 되게). 실제 응답은 계속 PlacesService.detail() 이 만든 그대로.
 *
 * 필드 목록은 추측이 아니라 운영 API 실호출로 확인한 키다(축제 3건 표본에서 intro 22키가 동일하게
 * 관측됨). 다만 TourAPI 는 값이 비어있는 필드를 자주 내려주고(빈 문자열/null) 콘텐츠마다 편차가
 * 커서 **전 필드를 optional 로 문서화**한다 — 특히 아래 두 가지는 실측에서 직접 확인된 편차다:
 *  - festivaltype/progresstype: 표본 3건 중 2건이 null 또는 빈 문자열 → 진행상태 판정에 쓰면 안 됨
 *    (그래서 목록의 status 는 이 필드가 아니라 eventstartdate/eventenddate 로 계산한다)
 *  - images: 0~9건으로 편차, related: 0~3건(축제 related 는 반경 10km 내 "다른 축제"라 자주 빔)
 */
export class FestivalCommonDto {
  @ApiProperty({ required: false, example: '4090201' }) contentid?: string;
  @ApiProperty({ required: false, example: '15', description: '축제/공연/행사 = 15' }) contenttypeid?: string;
  @ApiProperty({ required: false, example: '가든 나이트 마켓' }) title?: string;
  @ApiProperty({ required: false }) addr1?: string;
  @ApiProperty({ required: false }) addr2?: string;
  @ApiProperty({ required: false }) zipcode?: string;
  @ApiProperty({ required: false, description: '축제 소개 본문(HTML 엔티티가 섞여 올 수 있음)' }) overview?: string;
  @ApiProperty({ required: false, description: '대표 이미지 URL(없으면 빈 문자열)' }) firstimage?: string;
  @ApiProperty({ required: false, description: '대표 이미지 썸네일 URL' }) firstimage2?: string;
  @ApiProperty({ required: false, description: '공식 홈페이지(앵커 태그 문자열로 올 수 있음)' }) homepage?: string;
  @ApiProperty({ required: false }) tel?: string;
  @ApiProperty({ required: false }) telname?: string;
  @ApiProperty({ required: false, description: '경도(lng) — 문자열' }) mapx?: string;
  @ApiProperty({ required: false, description: '위도(lat) — 문자열' }) mapy?: string;
  @ApiProperty({ required: false, description: '지도 확대 레벨' }) mlevel?: string;
  @ApiProperty({ required: false, description: 'TourAPI 지역코드(시도)' }) areacode?: string;
  @ApiProperty({ required: false, description: 'TourAPI 시군구코드' }) sigungucode?: string;
  @ApiProperty({ required: false }) cat1?: string;
  @ApiProperty({ required: false }) cat2?: string;
  @ApiProperty({ required: false }) cat3?: string;
  @ApiProperty({ required: false }) createdtime?: string;
  @ApiProperty({ required: false }) modifiedtime?: string;
}

/** TourAPI detailIntro2(contentTypeId=15) 실측 22키 — 전부 optional. */
export class FestivalIntroDto {
  @ApiProperty({ required: false, example: '20260729', description: '행사 시작일 YYYYMMDD' }) eventstartdate?: string;
  @ApiProperty({ required: false, example: '20260829', description: '행사 종료일 YYYYMMDD' }) eventenddate?: string;
  @ApiProperty({ required: false, description: '행사 장소' }) eventplace?: string;
  @ApiProperty({ required: false, description: '행사 홈페이지' }) eventhomepage?: string;
  @ApiProperty({ required: false, description: '공연/행사 시간' }) playtime?: string;
  @ApiProperty({ required: false, description: '이용 요금' }) usetimefestival?: string;
  @ApiProperty({ required: false, description: '관람 소요시간' }) spendtimefestival?: string;
  @ApiProperty({ required: false, description: '할인 정보' }) discountinfofestival?: string;
  @ApiProperty({ required: false, description: '예매처' }) bookingplace?: string;
  @ApiProperty({ required: false, description: '행사장 위치 안내' }) placeinfo?: string;
  @ApiProperty({ required: false, description: '행사 프로그램' }) program?: string;
  @ApiProperty({ required: false, description: '부대 행사' }) subevent?: string;
  @ApiProperty({ required: false, description: '주최자' }) sponsor1?: string;
  @ApiProperty({ required: false, description: '주최자 연락처' }) sponsor1tel?: string;
  @ApiProperty({ required: false, description: '주관사' }) sponsor2?: string;
  @ApiProperty({ required: false, description: '주관사 연락처' }) sponsor2tel?: string;
  @ApiProperty({ required: false, description: '관람 가능 연령' }) agelimit?: string;
  @ApiProperty({ required: false, description: '⚠️ 실측상 자주 비어있음 — 진행상태 판정에 쓰지 말 것' }) festivaltype?: string;
  @ApiProperty({ required: false, description: '축제 등급' }) festivalgrade?: string;
  @ApiProperty({ required: false, description: '⚠️ 실측상 자주 비어있음 — 진행상태는 목록 응답의 status 필드 사용' }) progresstype?: string;
  @ApiProperty({ required: false }) contentid?: string;
  @ApiProperty({ required: false }) contenttypeid?: string;
}

export class FestivalDetailResponseDto {
  @ApiProperty({ type: FestivalCommonDto, nullable: true, description: 'TourAPI detailCommon2 원본(축제 기준)' })
  common!: FestivalCommonDto | null;

  @ApiProperty({ type: FestivalIntroDto, nullable: true, description: 'TourAPI detailIntro2 원본(축제 전용 필드)' })
  intro!: FestivalIntroDto | null;

  @ApiProperty({ type: [String], description: '추가 이미지 URL 목록(실측 0~9건, 없을 수 있음)' })
  images!: string[];

  @ApiProperty({ type: [PlaceRelatedDto], description: '반경 10km 내 다른 축제(실측 0~3건, 주변에 없으면 빈 배열)' })
  related!: PlaceRelatedDto[];

  @ApiProperty({ type: [PlaceCourseRefDto], description: '축제에는 해당 없음(항상 빈 배열) — place 상세와 응답 모양을 공유해서 남아있는 필드' })
  course!: PlaceCourseRefDto[];

  @ApiProperty({ required: false, description: 'true 면 TourAPI 장애로 place_cache 폴백 결과(AI-SRV-012)' })
  degraded?: boolean;
}

/** 목록(GET /festivals) 응답 — 기존 {totalCount, items} 를 유지한 채 total/hasNext 만 추가(비파괴). */
export class FestivalListResponseDto {
  @ApiProperty({ description: '기존 필드 — TourAPI totalCount 그대로(하위호환 유지)' })
  totalCount!: number;

  @ApiProperty({
    type: [Object],
    description: 'TourAPI 원본 item + 서버가 계산한 status 필드. status 는 eventstartdate/eventenddate 와 오늘(KST) 비교 결과(ongoing|upcoming|ended)',
  })
  items!: Record<string, unknown>[];

  @ApiProperty({ description: 'totalCount 와 동일(우리 목록 응답 컨벤션 정합용 별칭)' })
  total!: number;

  @ApiProperty({ description: 'page*pageSize < total' })
  hasNext!: boolean;

  @ApiProperty({ required: false }) degraded?: boolean;
}
