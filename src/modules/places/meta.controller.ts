import { Controller, Get } from '@nestjs/common';
import { PlacesService } from './places.service';

// 실제 경로: /api/v1/meta/areas, /api/v1/meta/categories
@Controller('meta')
export class MetaController {
  constructor(private readonly places: PlacesService) {}

  @Get('areas')
  areas() {
    return this.places.areas();
  }

  @Get('categories')
  categories() {
    return this.places.categories();
  }
}
