import { Module } from '@nestjs/common';
import { TourApiModule } from '../../integrations/tour-api/tour-api.module';
import { KakaoLocalModule } from '../../integrations/kakao-local/kakao-local.module';
import { RegionsModule } from '../regions/regions.module';
import { PlacesController } from './places.controller';
import { MetaController } from './meta.controller';
import { PlaceCacheService } from './place-cache.service';
import { PlacesService } from './places.service';

@Module({
  imports: [TourApiModule, KakaoLocalModule, RegionsModule], // RegionsModule — COM-DATA-004 PlaceCache 의 regionId 연결(RegionsService)
  controllers: [PlacesController, MetaController],
  providers: [PlacesService, PlaceCacheService],
  exports: [PlacesService], // B4 여행기록 자동 장소매칭에서 재사용
})
export class PlacesModule {}
