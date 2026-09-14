import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PlacesModule } from '../places/places.module';
import { TripsController } from './trips.controller';
import { PublicTripsController } from './public-trips.controller';
import { TripsService } from './trips.service';
import { DailyCourseService } from './daily-course.service';
import { IdempotencyInterceptor } from './idempotency.interceptor';
import { DiaryEditorStateService } from './diary-editor-state.service';

@Module({
  imports: [
    JwtModule.register({}), // JwtAuthGuard
    PlacesModule, // 위치 자동 장소매칭 (PlaceCacheService — TR-BE-005 흡수, P4)
  ],
  controllers: [TripsController, PublicTripsController], // PublicTripsController — TR-BE-013 흡수(P6), 가드 없음
  providers: [TripsService, JwtAuthGuard, DailyCourseService, IdempotencyInterceptor, DiaryEditorStateService], // TR-BE-012(P5)/014(P6) · MP 흡수(P1)
  exports: [TripsService, DailyCourseService], // DailyCourseService — scripts/recompute-daily-courses.ts 가 app.get() 으로 꺼내 쓴다
})
export class TripsModule {}
