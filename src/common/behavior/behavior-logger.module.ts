import { Global, Module } from '@nestjs/common';
import { BehaviorLoggerService } from './behavior-logger.service';

// 지도·소셜 등 여러 모듈이 곁다리 행동 로그를 남기므로 전역 등록(BlockFilterModule 과 동일 패턴).
@Global()
@Module({
  providers: [BehaviorLoggerService],
  exports: [BehaviorLoggerService],
})
export class BehaviorLoggerModule {}
