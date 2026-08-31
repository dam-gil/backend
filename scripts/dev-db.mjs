/**
 * 로컬 개발용 임베디드 Postgres (설치 불필요).
 * PGlite(WASM Postgres)를 표준 와이어 프로토콜로 127.0.0.1:5432 에 노출한다.
 * → Prisma/앱이 DATABASE_URL(postgresql://localhost:5432) 그대로 접속.
 *
 * 실행:  node scripts/dev-db.mjs   (Ctrl+C 종료)
 * 주의:  docker 로 진짜 postgres 를 쓸 수 있으면 그걸 우선. 이건 로컬 검증용 대체재.
 */
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { fileURLToPath } from 'node:url';

const DATA_DIR = fileURLToPath(new URL('../.pglite', import.meta.url));

const db = await PGlite.create(DATA_DIR); // 디렉토리에 영속 → 재시작해도 데이터 유지
const server = new PGLiteSocketServer({
  db,
  port: 5432,
  host: '127.0.0.1',
  maxConnections: 20,
});
await server.start();
console.log(`[dev-db] PGlite Postgres on 127.0.0.1:5432 (data: ${DATA_DIR})`);

async function shutdown() {
  try {
    await server.stop();
    await db.close();
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
