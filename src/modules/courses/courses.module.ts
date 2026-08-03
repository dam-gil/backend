import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { BullModule } from '@nestjs/bullmq';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PlacesModule } from '../places/places.module';
import { CoursesController } from './courses.controller';
import { CoursesService } from './courses.service';
import { CourseGenerationProcessor } from './course-generation.processor';
import { COURSE_QUEUE } from './course-queue.constants';

@Module({
  imports: [
    JwtModule.register({}), // JwtAuthGuard
    PlacesModule, // 후보 수집(areaBased/search/detail)
    BullModule.registerQueue({ name: COURSE_QUEUE }), // AI-SRV-005
  ],
  controllers: [CoursesController],
  providers: [CoursesService, JwtAuthGuard, CourseGenerationProcessor],
})
export class CoursesModule {}
