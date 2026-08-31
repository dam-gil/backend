import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import {
  FestivalSearchQueryDto,
  SearchQueryDto,
} from './dto/search-query.dto';
import {
  DiarySearchResponseDto,
  FestivalSearchResponseDto,
  RegionFilterResponseDto,
  RegionSearchResponseDto,
  UserSearchResponseDto,
} from './dto/search-response.dto';
import { SearchService } from './search.service';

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
  @ApiOperation({ summary: '활성 사용자 닉네임 검색' })
  @ApiResponse({ status: 200, type: UserSearchResponseDto })
  searchUsers(@Query() query: SearchQueryDto) {
    return this.search.searchUsers(query);
  }

  @Get('diaries')
  @ApiOperation({ summary: '공개 다이어리 제목 검색' })
  @ApiResponse({ status: 200, type: DiarySearchResponseDto })
  searchDiaries(@Query() query: SearchQueryDto) {
    return this.search.searchDiaries(query);
  }
}
