import { Global, Module } from '@nestjs/common';
import { BlockFilterService } from './block-filter.service';

// 피드/소셜/모더레이션 어디서나 주입 가능하도록 전역 등록.
@Global()
@Module({
  providers: [BlockFilterService],
  exports: [BlockFilterService],
})
export class BlockFilterModule {}
