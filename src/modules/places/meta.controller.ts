import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { TourApiResultDto } from './dto/place-response.dto';
import { PlacesService } from './places.service';

// 실제 경로: /api/v1/meta/areas, /api/v1/meta/categories
@ApiTags('meta')
@Controller('meta')
export class MetaController {
  constructor(private readonly places: PlacesService) {}

  @ApiOperation({ summary: 'TourAPI 시도 코드 목록(areaCode)' })
  @ApiResponse({ status: 200, type: TourApiResultDto, description: 'items = { rnum, code, name } — code 를 areaCode 파라미터에 그대로 쓴다' })
  @Get('areas')
  areas() {
    return this.places.areas();
  }

  @ApiOperation({ summary: 'TourAPI 대분류 카테고리 코드 목록' })
  @ApiResponse({ status: 200, type: TourApiResultDto, description: 'items = { rnum, code, name } — TourAPI cat1 대분류' })
  @Get('categories')
  categories() {
    return this.places.categories();
  }
}
