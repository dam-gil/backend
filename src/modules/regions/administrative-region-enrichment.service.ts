import { Injectable } from '@nestjs/common';
import { KakaoLocalService } from '../../integrations/kakao-local/kakao-local.service';

export interface AdministrativeRegionEnrichment {
  emdName: string | null;
  riName: string | null;
  legalRegionCode: string;
  regionEnrichedAt: Date;
}

@Injectable()
export class AdministrativeRegionEnrichmentService {
  constructor(private readonly kakao: KakaoLocalService) {}

  async enrichByCoordinate(
    lat: number,
    lng: number,
  ): Promise<AdministrativeRegionEnrichment | null> {
    const result = await this.kakao.coord2RegionCode(
      String(lng),
      String(lat),
    );
    const legalRegion = result.legalRegion;

    if (legalRegion?.region_type !== 'B') {
      return null;
    }

    const legalRegionCode = legalRegion.code.trim();

    if (!legalRegionCode) {
      return null;
    }

    return {
      emdName:
        legalRegion.region_3depth_name.trim() || null,
      riName:
        legalRegion.region_4depth_name.trim() || null,
      legalRegionCode,
      regionEnrichedAt: new Date(),
    };
  }
}
