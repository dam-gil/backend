import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { TourApiModule } from '../../integrations/tour-api/tour-api.module';
import { KakaoLocalModule } from '../../integrations/kakao-local/kakao-local.module';
import { RegionsModule } from '../regions/regions.module';
import { PlacesController } from './places.controller';
import { MetaController } from './meta.controller';
import { PlaceCacheService } from './place-cache.service';
import { PlacesService } from './places.service';
import { PlaceMasterService } from './place-master.service';

@Module({
  imports: [TourApiModule, KakaoLocalModule, RegionsModule, JwtModule.register({})], // JwtModule — POST /places/from-kakao 한 라우트만 JwtAuthGuard(나머지 조회는 공개 유지) // RegionsModule — COM-DATA-004 PlaceCache 의 regionId 연결(RegionsService)
  controllers: [PlacesController, MetaController],
  // PlaceMasterService — AI-DATA-002/003/004 통합(2026-08-04), 2026-08-06 courses.service.ts 에
  // 실배선(mustInclude/liked/start 사용자 선택 장소 → Place Master 연결, best-effort).
  providers: [PlacesService, PlaceCacheService, PlaceMasterService, JwtAuthGuard],
  exports: [PlacesService, PlaceMasterService, PlaceCacheService], // B4 자동 장소매칭 / CoursesModule 의 Place Master 연동 / TripsModule 의 TR-BE-005 흡수(P4)
})
export class PlacesModule {}
