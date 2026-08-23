import { Module } from '@nestjs/common';
import { KakaoLocalModule } from '../../integrations/kakao-local/kakao-local.module';
import { AdministrativeRegionEnrichmentService } from './administrative-region-enrichment.service';
import { RegionsService } from './regions.service';

// COM-DATA-003 — 지역 코드 표준화. 컨트롤러 없음(이번 범위는 내부 조회 함수까지) — 후속 모듈(추천/코스/
// 여행기록)이 점진적으로 RegionsService 를 주입해 area 코드 처리를 옮겨갈 수 있도록 export.
@Module({
  imports: [KakaoLocalModule],
  providers: [RegionsService, AdministrativeRegionEnrichmentService],
  exports: [RegionsService, AdministrativeRegionEnrichmentService],
})
export class RegionsModule {}
