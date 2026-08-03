import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { ExternalApiStatsService } from '../common/external-stats/external-api-stats.service';

export interface HealthReport {
  status: 'ok' | 'degraded';
  uptimeSec: number;
  checks: {
    db: 'up' | 'down';
    redis: 'up' | 'down'; // Redis 미배포 상태라 항상 down→status degraded — Phase 3 Redis 배포 시 해소 예정, 이번 태스크 범위 아님
    tourApiKey: 'set' | 'missing';
  };
  externalApis: { service: string; date: string; callCount: number; errorCount: number; errorRate: number }[]; // AI-SRV-012
}

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly externalStats: ExternalApiStatsService,
  ) {}

  async check(): Promise<HealthReport> {
    const [db, redis, externalApis] = await Promise.all([this.prisma.ping(), this.redis.ping(), this.externalStats.todaySnapshot()]);
    const tourApiKey = process.env.TOUR_API_KEY ? 'set' : 'missing';
    const allUp = db && redis;
    return {
      status: allUp ? 'ok' : 'degraded',
      uptimeSec: Math.round(process.uptime()),
      checks: {
        db: db ? 'up' : 'down',
        redis: redis ? 'up' : 'down',
        tourApiKey,
      },
      externalApis,
    };
  }
}
