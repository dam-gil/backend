import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

export interface HealthReport {
  status: 'ok' | 'degraded';
  uptimeSec: number;
  checks: {
    db: 'up' | 'down';
    redis: 'up' | 'down';
    tourApiKey: 'set' | 'missing';
  };
}

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async check(): Promise<HealthReport> {
    const [db, redis] = await Promise.all([this.prisma.ping(), this.redis.ping()]);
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
    };
  }
}
