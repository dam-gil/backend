import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  readonly client: Redis;

  constructor(config: ConfigService) {
    const url = config.get<string>('REDIS_URL') ?? 'redis://localhost:6379';
    // Redis 미기동이어도 앱이 죽지 않도록: 지연 연결 + 재시도 제한 + offline 큐 비활성.
    this.client = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null, // 무한 재시도/로그 스팸 방지
    });
    this.client.on('error', (e) => this.logger.debug(`redis: ${e.message}`));
  }

  /** health 체크용 핑 (실패해도 예외를 던지지 않음) */
  async ping(): Promise<boolean> {
    try {
      if (this.client.status === 'end' || this.client.status === 'wait') {
        await this.client.connect();
      }
      const pong = await this.client.ping();
      return pong === 'PONG';
    } catch {
      return false;
    }
  }

  async onModuleDestroy() {
    try {
      this.client.disconnect();
    } catch {
      /* noop */
    }
  }
}
