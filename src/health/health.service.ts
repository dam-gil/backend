import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { ExternalApiStatsService } from '../common/external-stats/external-api-stats.service';
import { AppEnv, resolveAppEnv } from '../config/app-env';

export interface HealthReport {
  status: 'ok' | 'degraded';
  appEnv: AppEnv; // AI-SRV-001 — 지금 이 프로세스가 어느 프로파일로 떠 있는지 외부에서 바로 확인 가능하게
  uptimeSec: number;
  checks: {
    db: 'up' | 'down';
    redis: 'up' | 'down';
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
      appEnv: resolveAppEnv(),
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
