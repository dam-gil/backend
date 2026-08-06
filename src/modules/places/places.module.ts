import { Module } from '@nestjs/common';
import { TourApiModule } from '../../integrations/tour-api/tour-api.module';
import { KakaoLocalModule } from '../../integrations/kakao-local/kakao-local.module';
import { RegionsModule } from '../regions/regions.module';
import { PlacesController } from './places.controller';
import { MetaController } from './meta.controller';
import { PlaceCacheService } from './place-cache.service';
import { PlacesService } from './places.service';
import { PlaceMasterService } from './place-master.service';

@Module({
  imports: [TourApiModule, KakaoLocalModule, RegionsModule], // RegionsModule — COM-DATA-004 PlaceCache 의 regionId 연결(RegionsService)
  controllers: [PlacesController, MetaController],
  // PlaceMasterService — AI-DATA-002/003/004 통합(2026-08-04). 아직 어떤 컨트롤러/서비스도 주입해서
  // 안 씀(courses.service.ts 연동은 공동 후속 과제로 분리, 07_NEXT_STEPS 참고) — DI 등록만 미리 해둠.
  providers: [PlacesService, PlaceCacheService, PlaceMasterService],
  exports: [PlacesService], // B4 여행기록 자동 장소매칭에서 재사용
})
export class PlacesModule {}
