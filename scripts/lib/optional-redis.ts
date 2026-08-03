import Redis from 'ioredis';
import { RedisMemoryServer } from 'redis-memory-server';

/** REDIS_URL 이 실제로 응답하는지 짧게 핑 — .env 의 REDIS_URL=redis://localhost:6379(로컬 기본값,
 * 실제로 안 떠 있을 수 있음) 을 "설정돼 있으니 진짜 떠 있다"고 오판하지 않기 위함. */
async function isReachable(url: string): Promise<boolean> {
  const client = new Redis(url, { lazyConnect: true, connectTimeout: 800, maxRetriesPerRequest: 1, retryStrategy: () => null });
  try {
    await client.connect();
    await client.ping();
    return true;
  } catch {
    return false;
  } finally {
    client.disconnect();
  }
}

/**
 * AI-SRV-005 검증 스크립트 공용 — REDIS_URL 이 실제로 응답하면(EC2 등 진짜 Redis 가 떠 있는 환경)
 * 그걸 그대로 쓰고, 아니면(로컬 dev, .env 의 기본값만 있고 실제 서버는 없는 경우 포함)
 * redis-memory-server 로 임시 인스턴스를 띄운다. redis-memory-server 는 플랫폼별 프리빌드 바이너리가
 * 없으면 소스 빌드를 시도하는데, EC2(ARM64, 빌드툴 없는 슬림 이미지)에선 이게 실패함 — 실제 redis
 * 컨테이너가 이미 있는 환경에서는 아예 이 경로를 안 타게 하는 게 목적.
 */
export async function ensureRedisUrl(): Promise<() => Promise<void>> {
  if (process.env.REDIS_URL && (await isReachable(process.env.REDIS_URL))) {
    return async () => {}; // 외부에서 이미 떠 있는 진짜 Redis 사용 — 정리할 것 없음
  }
  const server = new RedisMemoryServer();
  process.env.REDIS_URL = `redis://${await server.getHost()}:${await server.getPort()}`;
  return async () => {
    await server.stop();
  };
}
