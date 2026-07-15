import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { AdminGuard } from '../../common/auth/admin.guard';
import { AccountController } from './account.controller';
import { AccountService } from './account.service';
import { ModerationController } from './moderation.controller';
import { ModerationService } from './moderation.service';

@Module({
  imports: [JwtModule.register({})], // JwtAuthGuard
  controllers: [ModerationController, AccountController],
  providers: [ModerationService, AccountService, JwtAuthGuard, AdminGuard],
  exports: [AccountService], // UsersModule(/users/me) 이 동일 purge 를 재사용
})
export class ModerationModule {}
