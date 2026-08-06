import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PlacesModule } from '../places/places.module';
import { TripsController } from './trips.controller';
import { TripsService } from './trips.service';
import { DailyCourseService } from './daily-course.service';

@Module({
  imports: [
    JwtModule.register({}), // JwtAuthGuard
    PlacesModule, // 위치 자동 장소매칭 (PlaceCacheService — TR-BE-005 흡수, P4)
  ],
  controllers: [TripsController],
  providers: [TripsService, JwtAuthGuard, DailyCourseService], // DailyCourseService — TR-BE-012 흡수(P5)
})
export class TripsModule {}
