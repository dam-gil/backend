import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PlacesModule } from '../places/places.module';
import { S3Module } from '../../integrations/s3/s3.module';
import { MapController } from './map.controller';
import { MapService } from './map.service';
import { PlaceCacheBboxSource } from './map-bbox.source';

@Module({
  imports: [
    JwtModule.register({}), // JwtAuthGuard
    PlacesModule, // 기존 검색/상세(PlacesService) 재사용 — 지도 전용 조회 로직을 새로 만들지 않음
    S3Module, // 관련 다이어리 썸네일 presign(MAP-BE-008)
  ],
  controllers: [MapController],
  providers: [MapService, PlaceCacheBboxSource, JwtAuthGuard],
})
export class MapModule {}
