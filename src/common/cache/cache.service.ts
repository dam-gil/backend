import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';

/**
 * Redis 기반 캐시 + TourAPI 일일 쿼터 카운터.
 * Redis 미기동이어도 앱이 죽지 않도록 **모든 작업이 graceful degrade**:
 *  - get 실패 → null(캐시 미스로 취급, 실호출 폴백)
 *  - set/incr 실패 → no-op
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);
  constructor(private readonly redis: RedisService) {}

  private async ready(): Promise<boolean> {
    const c = this.redis.client;
    if (c.status === 'ready') return true;
    if (c.status === 'wait' || c.status === 'end' || c.status === 'close') {
      try {
        await c.connect();
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  async get<T>(key: string): Promise<T | null> {
    try {
      if (!(await this.ready())) return null;
      const v = await this.redis.client.get(key);
      return v ? (JSON.parse(v) as T) : null;
    } catch {
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSec: number): Promise<void> {
    try {
      if (!(await this.ready())) return;
      await this.redis.client.set(key, JSON.stringify(value), 'EX', ttlSec);
    } catch {
      /* graceful no-op */
    }
  }

  /**
   * 1회용 토큰(예: OAuth state) 조회+즉시삭제(GETDEL, 원자적) — 재전송/재사용 방지.
   * Redis 미기동 시 null(그 요청은 "만료/무효"로 처리 — state 검증이 필수인 흐름에서만 쓸 것).
   */
  async takeOnce<T>(key: string): Promise<T | null> {
    try {
      if (!(await this.ready())) return null;
      const v = await this.redis.client.getdel(key);
      return v ? (JSON.parse(v) as T) : null;
    } catch {
      return null;
    }
  }

  /**
   * 실호출 1건 소비를 기록하고 한도 초과 여부 반환.
   * Redis 미기동 시엔 항상 허용(가드 비활성) — 개발 편의.
   */
  async consumeQuota(limit = 900, prefix = 'tour'): Promise<{ allowed: boolean; count: number }> {
    try {
      if (!(await this.ready())) return { allowed: true, count: 0 };
      const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const key = `${prefix}:quota:${day}`;
      const count = await this.redis.client.incr(key);
      if (count === 1) await this.redis.client.expire(key, 60 * 60 * 26);
      return { allowed: count <= limit, count };
    } catch {
      return { allowed: true, count: 0 };
    }
  }

  /**
   * 캐시 우선 조회 → 미스 시 loader 실행 후 저장.
   * loader 는 실호출이므로 쿼터를 소비한다.
   */
  async wrap<T>(key: string, ttlSec: number, loader: () => Promise<T>): Promise<T> {
    const hit = await this.get<T>(key);
    if (hit !== null) return hit;
    const fresh = await loader();
    await this.set(key, fresh, ttlSec);
    return fresh;
  }
}
