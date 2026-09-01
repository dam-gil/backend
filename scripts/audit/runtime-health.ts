/**
 * 런타임 헬스 — 부수효과 없는 범위만.
 *   1) 인증 게이트: 보호 라우트에 토큰 없이 → 401 인가
 *   2) 대표 GET: 200 + 본문 유효한가
 *   3) 입력 검증: 잘못된 파라미터 → 400 표준 에러({error:{code,message,detail}}) 인가
 * GET 만 호출한다. POST/PUT/DELETE 는 한 건도 호출하지 않는다(부수효과 금지).
 */
import * as path from 'path';
const DIST = path.join(__dirname, '..', '..', 'dist', 'src');
/* eslint-disable @typescript-eslint/no-var-requires */
require(path.join(DIST, 'config', 'load-env'));
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { AppModule } = require(path.join(DIST, 'app.module'));
const { AllExceptionsFilter } = require(path.join(DIST, 'common', 'filters', 'all-exceptions.filter'));
const { PrismaClient } = require('@prisma/client');
const jwt = require('jsonwebtoken');

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3193, BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

/** 보호 라우트(GET 만) — 토큰 없이 401 이어야 한다. */
const GUARDED = [
  '/api/v1/users/me', '/api/v1/trips', '/api/v1/saves', '/api/v1/map/saved-markers',
  '/api/v1/feed/me', '/api/v1/blocks', '/api/v1/reports/me', '/api/v1/inquiries/me',
  '/api/v1/recommend', '/api/v1/account/deletion/status', '/api/v1/courses/mine',
];
/** 공개 라우트 — 토큰 없이 200 이어야 한다. */
const PUBLIC_GET = [
  '/api/v1/meta/areas', '/api/v1/meta/categories', '/api/v1/settings',
  '/api/v1/search/regions?q=서울', '/api/v1/search/region-filters',
  '/api/v1/public/trips', '/health',
];
/** 잘못된 입력 → 400 표준 에러 */
const BAD_INPUT = [
  ['/api/v1/map/places?swLat=99&swLng=126&neLat=37&neLng=127', 'bbox sw>ne·위도범위'],
  ['/api/v1/map/places/x?lat=37', '좌표 한쪽만'],
  ['/api/v1/map/search?q=', 'q 빈값'],
  ['/api/v1/map/places/x/diaries?pageSize=999', 'pageSize 상한'],
  ['/api/v1/search/diaries?page=0', 'page 하한'],
];

async function main() {
  const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL + '&pgbouncer=true' });
  const U = 90600;
  await prisma.user.upsert({
    where: { id: BigInt(U) },
    create: { id: BigInt(U), email: `audit-${U}@test.local`, nickname: '감사' },
    update: { deletedAt: null, status: 'active' },
  });
  const token = jwt.sign({ sub: String(U) }, process.env.JWT_SECRET!, { expiresIn: '15m' });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.listen(PORT);

  console.log('\n── 1) 인증 게이트(토큰 없이 GET) ──');
  for (const p of GUARDED) {
    const r = await fetch(BASE + p);
    check(`401 ${p}`, r.status === 401, `status=${r.status}`);
    await sleep(500); // AppThrottlerGuard BURST 회피
  }

  console.log('\n── 2) 공개 GET(토큰 없이) ──');
  for (const p of PUBLIC_GET) {
    const r = await fetch(BASE + p);
    const body = await r.text();
    check(`200 ${p}`, r.status === 200 && body.length > 0, `status=${r.status} bytes=${body.length}`);
    await sleep(500);
  }

  console.log('\n── 3) 보호 GET(유효 토큰) ──');
  for (const p of ['/api/v1/users/me', '/api/v1/trips', '/api/v1/saves', '/api/v1/map/saved-markers', '/api/v1/feed/me', '/api/v1/blocks', '/api/v1/recommend']) {
    const r = await fetch(BASE + p, { headers: { Authorization: 'Bearer ' + token } });
    const body = await r.text();
    check(`200 ${p}`, r.status === 200, `status=${r.status} bytes=${body.length}`);
    await sleep(500);
  }

  console.log('\n── 4) 입력 검증 → 400 + 표준 에러 포맷 ──');
  for (const [p, label] of BAD_INPUT) {
    const r = await fetch(BASE + p, { headers: { Authorization: 'Bearer ' + token } });
    let j: any = null;
    try { j = JSON.parse(await r.text()); } catch { /* noop */ }
    const std = !!(j?.error && typeof j.error.code === 'string' && typeof j.error.message === 'string' && 'detail' in j.error);
    check(`400+표준포맷 ${label}`, r.status === 400 && std, `status=${r.status} code=${j?.error?.code ?? '-'}`);
    await sleep(500);
  }

  await app.close();
  await prisma.behaviorLog.deleteMany({ where: { userId: BigInt(U) } });
  await prisma.user.deleteMany({ where: { id: BigInt(U) } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
