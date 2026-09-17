import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { OptionalJwtAuthGuard } from '../../common/auth/optional-jwt-auth.guard';
import { TripsModule } from '../trips/trips.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({
  imports: [
    JwtModule.register({}), // OptionalJwtAuthGuard — 토큰이 있을 때만 뷰어를 식별(차단 필터용)
    TripsModule,
  ],
  controllers: [SearchController],
  providers: [SearchService, OptionalJwtAuthGuard],
})
export class SearchModule {}
