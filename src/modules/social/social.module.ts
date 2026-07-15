import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { SocialController } from './social.controller';
import { SocialService } from './social.service';

@Module({
  imports: [JwtModule.register({})], // JwtAuthGuard
  controllers: [SocialController],
  providers: [SocialService, JwtAuthGuard],
})
export class SocialModule {}
