import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { FeedController } from './feed.controller';
import { FeedService } from './feed.service';

@Module({
  imports: [JwtModule.register({})], // JwtAuthGuard
  controllers: [FeedController],
  providers: [FeedService, JwtAuthGuard],
})
export class FeedModule {}
