import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser } from '../../common/auth/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/auth/optional-jwt-auth.guard';
import {
  FestivalSearchQueryDto,
  SearchQueryDto,
  UnifiedSearchQueryDto,
} from './dto/search-query.dto';
import {
  DiarySearchResponseDto,
  FestivalSearchResponseDto,
  RegionFilterResponseDto,
  RegionSearchResponseDto,
  UnifiedSearchResponseDto,
  UserSearchResponseDto,
} from './dto/search-response.dto';
import { SearchService } from './search.service';

/**
 * 검색 — **비인증 계약 유지**(토큰 없이도 전부 200).
 *
 * 2026-09-17(애플 재심사 — 차단 커버리지): 사용자/다이어리/통합 3개 라우트에만 `OptionalJwtAuthGuard`
 * 를 건다. 인증 필수로 바뀐 게 아니라, 토큰이 있을 때만 뷰어를 알아내 상호 차단 대상을 결과에서
 * 빼기 위한 것이다(토큰이 없거나 만료면 그대로 익명 통과 → 기존 결과 그대로).
 * 지역·축제·지역필터 3개는 사용자 생성 콘텐츠(UGC)가 아니라 차단 개념이 없어서 가드를 안 붙인다.
 */
@ApiTags('search')
@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get('regions')
  @ApiOperation({ summary: '지역 및 제주 읍면동 키워드 검색' })
  @ApiResponse({ status: 200, type: RegionSearchResponseDto })
  searchRegions(@Query() query: SearchQueryDto) {
    return this.search.searchRegions(query);
  }

  @Get('region-filters')
  @ApiOperation({ summary: '지역 상세 검색 필터용 전국 시도·시군구 트리' })
  @ApiResponse({ status: 200, type: RegionFilterResponseDto })
  getRegionFilters() {
    return this.search.getRegionFilters();
  }

  @Get('festivals')
  @ApiOperation({ summary: '공개 축제·행사 키워드 검색' })
  @ApiResponse({ status: 200, type: FestivalSearchResponseDto })
  searchFestivals(@Query() query: FestivalSearchQueryDto) {
    return this.search.searchFestivals(query);
  }

  @Get('users')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiBearerAuth('access-token') // 선택적 — 토큰을 주면 차단한 사용자가 결과에서 빠진다(없어도 200)
  @ApiOperation({ summary: '활성 사용자 닉네임 검색(토큰을 주면 상호 차단 사용자 제외)' })
  @ApiResponse({ status: 200, type: UserSearchResponseDto })
  searchUsers(@Query() query: SearchQueryDto, @CurrentUser() u?: AuthUser) {
    return this.search.searchUsers(query, u?.id);
  }

  @Get('unified')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiBearerAuth('access-token') // 선택적 — 하위 분기(users/diaries)에 차단 필터가 전파된다(없어도 200)
  @ApiOperation({ summary: '통합검색 스마트 라우팅 — 한글은 지역 분기, 영문/숫자는 사용자 분기(토큰을 주면 상호 차단 제외)' })
  @ApiResponse({ status: 200, type: UnifiedSearchResponseDto })
  searchUnified(@Query() query: UnifiedSearchQueryDto, @CurrentUser() u?: AuthUser) {
    return this.search.searchUnified(query, u?.id);
  }

  @Get('diaries')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiBearerAuth('access-token') // 선택적 — 토큰을 주면 차단 작성자의 다이어리가 빠진다(없어도 200)
  @ApiOperation({ summary: '공개 다이어리 제목 검색(토큰을 주면 상호 차단 작성자 제외)' })
  @ApiResponse({ status: 200, type: DiarySearchResponseDto })
  searchDiaries(@Query() query: SearchQueryDto, @CurrentUser() u?: AuthUser) {
    return this.search.searchDiaries(query, u?.id);
  }
}
