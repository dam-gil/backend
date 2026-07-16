import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PlacesService } from './places.service';

// 전역 프리픽스 적용 → 실제 경로는 /api/v1/places, /api/v1/festivals, /api/v1/courses
@ApiTags('places')
@Controller()
export class PlacesController {
  constructor(private readonly places: PlacesService) {}

  @Get('places/nearby')
  nearby(
    @Query('lat') lat: string,
    @Query('lng') lng: string,
    @Query('radius') radius?: string,
    @Query('type') type?: string,
    @Query('rows') rows?: string,
  ) {
    return this.places.nearby(lat, lng, radius ?? '3000', type, rows ?? '12');
  }

  @Get('places/search')
  search(@Query('q') q: string, @Query('type') type?: string, @Query('rows') rows?: string) {
    return this.places.search(q, type, rows ?? '12');
  }

  // 주의: 고정 경로(nearby/search)보다 아래에 둬 라우팅 충돌 방지
  @Get('places/:contentId')
  detail(@Param('contentId') contentId: string, @Query('contentTypeId') contentTypeId?: string) {
    return this.places.detail(contentId, contentTypeId ?? '12');
  }

  @Get('festivals')
  festivals(@Query('date') date?: string, @Query('areaCode') areaCode?: string, @Query('rows') rows?: string) {
    return this.places.festivals(date, areaCode, rows ?? '12');
  }

  @Get('courses')
  courses(@Query('areaCode') areaCode?: string, @Query('rows') rows?: string) {
    return this.places.courses(areaCode ?? '32', rows ?? '9');
  }
}
