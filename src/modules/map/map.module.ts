import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PlacesModule } from '../places/places.module';
import { MapController } from './map.controller';
import { MapService } from './map.service';

@Module({
  imports: [
    JwtModule.register({}), // JwtAuthGuard
    PlacesModule, // 기존 검색/상세(PlacesService) 재사용 — 지도 전용 조회 로직을 새로 만들지 않음
  ],
  controllers: [MapController],
  providers: [MapService, JwtAuthGuard],
})
export class MapModule {}
