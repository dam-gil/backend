/**
 * 로컬 개발용 S3 (설치 불필요). s3rver 를 127.0.0.1:9000 에 띄운다.
 * → 앱이 S3_ENDPOINT=http://localhost:9000 (path-style) 로 접속.
 * 실행:  node scripts/dev-s3.mjs   (Ctrl+C 종료)
 * 주의:  minio/실 S3 를 쓸 수 있으면 그걸 우선. 이건 로컬 검증용 대체재.
 */
import { mkdirSync } from 'node:fs';
import S3rver from 's3rver';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../.s3', import.meta.url));
mkdirSync(dir, { recursive: true });

const server = new S3rver({
  port: 9000,
  address: '127.0.0.1',
  silent: true,
  directory: dir,
  configureBuckets: [{ name: 'triplog-media' }],
});

server
  .run()
  .then(() => console.log('[dev-s3] s3rver on http://127.0.0.1:9000  bucket=triplog-media  (data: ' + dir + ')'))
  .catch((e) => {
    console.error('[dev-s3] 실패:', e);
    process.exit(1);
  });

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
