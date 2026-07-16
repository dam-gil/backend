import { Body, Controller, Get, Param, ParseIntPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { CreateUploadDto } from './dto/media.dto';
import { MediaService } from './media.service';

// 실제 경로: /api/v1/media ...  (모두 인증 필요)
@ApiTags('media')
@ApiBearerAuth('access-token')
@Controller('media')
@UseGuards(JwtAuthGuard)
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Post('upload-url')
  createUploadUrl(@CurrentUser() u: AuthUser, @Body() dto: CreateUploadDto) {
    return this.media.createUploadUrl(u.id, dto);
  }

  @Post(':id/complete')
  complete(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.media.complete(u.id, BigInt(id));
  }

  @Get(':id')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.media.get(u.id, BigInt(id));
  }
}
