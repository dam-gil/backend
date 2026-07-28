import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PlacesModule } from '../places/places.module';
import { CoursesController } from './courses.controller';
import { CoursesService } from './courses.service';

@Module({
  imports: [
    JwtModule.register({}), // JwtAuthGuard
    PlacesModule, // 후보 수집(areaBased/search/detail)
  ],
  controllers: [CoursesController],
  providers: [CoursesService, JwtAuthGuard],
})
export class CoursesModule {}
