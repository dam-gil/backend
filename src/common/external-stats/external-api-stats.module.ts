import { Global, Module } from '@nestjs/common';
import { ExternalApiStatsService } from './external-api-stats.service';

// tour-api/kakao-local(기록)·health(조회) 세 모듈이 서로 무관하게 이 서비스를 쓰기 때문에 전역 등록.
@Global()
@Module({
  providers: [ExternalApiStatsService],
  exports: [ExternalApiStatsService],
})
export class ExternalApiStatsModule {}
