/** REDIS_URL(redis://[:password@]host:port) → ioredis/BullMQ 연결 옵션. app.module.ts(BullMQ 전역
 * 연결)와 큐 검증 스크립트가 같은 파싱 로직을 따로 들고 있다가 어긋나는 걸 막기 위해 공유. */
export function parseRedisConnection(url: string) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username || undefined,
    password: u.password || undefined,
  };
}
