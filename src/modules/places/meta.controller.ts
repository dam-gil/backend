import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlacesService } from './places.service';

// 실제 경로: /api/v1/meta/areas, /api/v1/meta/categories
@ApiTags('meta')
@Controller('meta')
export class MetaController {
  constructor(private readonly places: PlacesService) {}

  @ApiOperation({ summary: 'TourAPI 시도 코드 목록(areaCode)' })
  @Get('areas')
  areas() {
    return this.places.areas();
  }

  @ApiOperation({ summary: 'TourAPI 대분류 카테고리 코드 목록' })
  @Get('categories')
  categories() {
    return this.places.categories();
  }
}
