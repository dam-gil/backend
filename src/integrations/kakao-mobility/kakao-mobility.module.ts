import { Module } from '@nestjs/common';
import { KakaoMobilityService } from './kakao-mobility.service';

@Module({
  providers: [KakaoMobilityService],
  exports: [KakaoMobilityService],
})
export class KakaoMobilityModule {}
