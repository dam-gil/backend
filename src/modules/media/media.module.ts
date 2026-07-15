import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';
import { MediaProcessor } from './media.processor';

@Module({
  imports: [JwtModule.register({})],
  controllers: [MediaController],
  providers: [MediaService, MediaProcessor, JwtAuthGuard],
})
export class MediaModule {}
