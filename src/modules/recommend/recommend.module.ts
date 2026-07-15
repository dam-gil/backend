import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { PlacesModule } from '../places/places.module';
import { RecommendController } from './recommend.controller';
import { RecommendService } from './recommend.service';

@Module({
  imports: [
    JwtModule.register({}), // JwtAuthGuard
    PlacesModule, // 후보 수집(areaBased/nearby/intro/festivals)
  ],
  controllers: [RecommendController],
  providers: [RecommendService, JwtAuthGuard],
})
export class RecommendModule {}
