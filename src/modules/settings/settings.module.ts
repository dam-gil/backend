import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { AdminGuard } from '../../common/auth/admin.guard';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

@Module({
  imports: [JwtModule.register({})], // JwtAuthGuard
  controllers: [SettingsController],
  providers: [SettingsService, JwtAuthGuard, AdminGuard],
})
export class SettingsModule {}
