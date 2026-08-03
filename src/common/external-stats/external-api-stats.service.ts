import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

export type ExternalApiName = 'tour' | 'kakao';

export interface ExternalApiStatSnapshot {
  service: ExternalApiName;
  date: string;
  callCount: number;
  errorCount: number;
  errorRate: number; // 0~1, callCount=0 이면 0
}

/**
 * AI-SRV-012 — 경량 일일 호출/오류 카운터. Redis 미배포(Phase 3 배포 시 해소 예정)라
 * CacheService.consumeQuota() 처럼 Redis 를 못 쓰고 Postgres 소형 테이블(ExternalApiDailyStat)로.
 * 무거운 지표 집계·알림(AI-SRV-014, 보류)과는 다른 층위 — 호출수·에러수·에러율만.
 */
@Injectable()
export class ExternalApiStatsService {
  private readonly logger = new Logger(ExternalApiStatsService.name);

  constructor(private readonly prisma: PrismaService) {}

  private today(): string {
    return new Date().toISOString().slice(0, 10).replace(/-/g, '');
  }

  /** 실제 fetch 시도 1건 기록(재시도 포함 — 재시도도 실제 외부 호출이라 그대로 카운트). 실패해도 앱을 막지 않음. */
  async record(service: ExternalApiName, success: boolean): Promise<void> {
    try {
      const date = this.today();
      await this.prisma.externalApiDailyStat.upsert({
        where: { service_date: { service, date } },
        create: { service, date, callCount: 1, errorCount: success ? 0 : 1 },
        update: { callCount: { increment: 1 }, ...(success ? {} : { errorCount: { increment: 1 } }) },
      });
    } catch (e) {
      this.logger.debug(`외부 API 호출 카운터 기록 실패(무시): ${(e as Error).message}`);
    }
  }

  /** 오늘자 스냅샷(둘 다) — /health 노출용. */
  async todaySnapshot(): Promise<ExternalApiStatSnapshot[]> {
    const date = this.today();
    const rows = await this.prisma.externalApiDailyStat.findMany({ where: { date } });
    const byService = new Map(rows.map((r) => [r.service, r]));
    return (['tour', 'kakao'] as ExternalApiName[]).map((service) => {
      const row = byService.get(service);
      const callCount = row?.callCount ?? 0;
      const errorCount = row?.errorCount ?? 0;
      return { service, date, callCount, errorCount, errorRate: callCount > 0 ? Math.round((errorCount / callCount) * 1000) / 1000 : 0 };
    });
  }
}
