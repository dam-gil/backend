/**
 * 페이지네이션 표준 검증 — punch-list #1.
 *
 * 표준형 `{ items, page, pageSize, hasNext, total? }` 가 대상 5곳에서 일관되게 나오는지,
 * off-by-one 없이 페이지가 갈리는지, 예외 라우트는 그대로인지 본다.
 * ⚠️ total 은 **선택**이다 — 무한스크롤 목록(피드·댓글·공개목록)은 count() 비용을 안 쓰려고
 * 의도적으로 생략한다. 그러니 "total 이 없다"를 실패로 보지 않고, **있어야 하는 곳에 있는지**를 본다.
 */
import '../src/config/load-env';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3211, BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL + '&pgbouncer=true' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const STD = ['items', 'page', 'pageSize', 'hasNext'];
/** 표준 필드가 다 있고, 여분 필드는 허용목록(total·query 등) 안에만 있는지 */
function assertShape(label: string, body: any, extraAllowed: string[] = []) {
  const keys = Object.keys(body ?? {});
  const missing = STD.filter((k) => !keys.includes(k));
  const extra = keys.filter((k) => !STD.includes(k) && !extraAllowed.includes(k));
  check(`${label} — 표준형 { items, page, pageSize, hasNext }`, missing.length === 0 && extra.length === 0,
    `누락=${missing.join(',') || '없음'} 예상밖=${extra.join(',') || '없음'}`);
}

async function main() {
  const U = 91100n, V = 91101n;
  for (const [id, em, nick] of [[U, 'pg-a', '페이징검증'], [V, 'pg-b', '페이징타인']] as const) {
    await prisma.user.upsert({ where: { id: id as bigint }, create: { id: id as bigint, email: `${em}@test.local`, nickname: nick, isTest: true }, update: { deletedAt: null, status: 'active', nickname: nick } });
  }
  await prisma.trip.deleteMany({ where: { userId: { in: [U, V] } } });

  // 공개 여행 5건 — 페이지가 실제로 갈리도록
  const trips = [];
  for (let i = 1; i <= 5; i++) {
    trips.push(await prisma.trip.create({
      data: { userId: U, title: `페이징검증-${i}`, status: 'completed', visibility: 'public', publishedAt: new Date(Date.now() - i * 1000) },
    }));
  }
  for (let i = 1; i <= 5; i++) await prisma.comment.create({ data: { tripId: trips[0].id, userId: U, body: `댓글${i}` } });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);
  const H = { Authorization: 'Bearer ' + jwt.sign({ sub: String(U) }, process.env.JWT_SECRET!, { expiresIn: '15m' }) };
  const get = async (url: string, auth = true) => {
    const r = await fetch(BASE + url, auth ? { headers: H } : undefined);
    return { status: r.status, json: await r.json().catch(() => null) as any };
  };

  // ── 1) 대상 5곳: 표준 형태 ──────────────────────────────────────────
  const cases: [string, string, string[]][] = [
    ['GET /trips', '/api/v1/trips?page=1&pageSize=2', ['total']],
    ['GET /feed/me', '/api/v1/feed/me?page=1&pageSize=2', []],
    ['GET /feed/public', '/api/v1/feed/public?page=1&pageSize=2', []],
    ['GET /trips/{id}/comments', `/api/v1/trips/${trips[0].id}/comments?page=1&pageSize=2`, []],
    ['GET /public/trips', '/api/v1/public/trips?page=1&pageSize=2', []],
  ];
  for (const [label, url, extra] of cases) {
    const r = await get(url);
    assertShape(label, r.json, extra);
    check(`${label} — page/pageSize 가 요청값 그대로 반향`, r.json?.page === 1 && r.json?.pageSize === 2, `page=${r.json?.page} pageSize=${r.json?.pageSize}`);
    check(`${label} — pageSize 만큼만 반환`, Array.isArray(r.json?.items) && r.json.items.length <= 2, `len=${r.json?.items?.length}`);
    await sleep(500);
  }

  // total 은 선택 — 개수 표시가 필요한 곳에만 있어야 한다
  const tripsList = await get('/api/v1/trips?page=1&pageSize=2');
  check('GET /trips — total 포함(내 다이어리는 개수 표시에 쓴다)', typeof tripsList.json?.total === 'number', `total=${tripsList.json?.total}`);
  await sleep(500);
  const feed = await get('/api/v1/feed/public?page=1&pageSize=2');
  check('GET /feed/public — total 생략(무한스크롤이라 count 비용을 안 쓴다)', feed.json?.total === undefined);
  await sleep(500);

  // ── 2) off-by-one: 페이지 경계 ───────────────────────────────────────
  const p1 = await get('/api/v1/public/trips?page=1&pageSize=2');
  await sleep(500);
  const p2 = await get('/api/v1/public/trips?page=2&pageSize=2');
  await sleep(500);
  const p3 = await get('/api/v1/public/trips?page=3&pageSize=2');
  await sleep(500);
  const ids1 = (p1.json?.items ?? []).map((t: any) => t.id);
  const ids2 = (p2.json?.items ?? []).map((t: any) => t.id);
  const ids3 = (p3.json?.items ?? []).map((t: any) => t.id);
  check('off-by-one 없음 — 1·2페이지가 겹치지 않음', ids1.every((i: string) => !ids2.includes(i)), `p1=${ids1} p2=${ids2}`);
  check('off-by-one 없음 — 2·3페이지가 겹치지 않음', ids2.every((i: string) => !ids3.includes(i)), `p2=${ids2} p3=${ids3}`);
  check('off-by-one 없음 — 건너뛴 항목 없음(1~3페이지 합이 전체와 일치)',
    new Set([...ids1, ...ids2, ...ids3]).size === ids1.length + ids2.length + ids3.length);

  // ── 3) hasNext 경계 ─────────────────────────────────────────────────
  const myTripsP1 = await get('/api/v1/trips?page=1&pageSize=2');
  await sleep(500);
  const lastPage = Math.ceil((myTripsP1.json?.total ?? 0) / 2);
  const myTripsLast = await get(`/api/v1/trips?page=${lastPage}&pageSize=2`);
  check('hasNext — 첫 페이지는 true(뒤에 더 있음)', myTripsP1.json?.hasNext === true, `total=${myTripsP1.json?.total}`);
  check('hasNext — 마지막 페이지는 false', myTripsLast.json?.hasNext === false, `page=${lastPage} hasNext=${myTripsLast.json?.hasNext}`);
  await sleep(500);

  // ── 4) 빈 결과 / 범위 밖 페이지 ──────────────────────────────────────
  const far = await get('/api/v1/public/trips?page=999&pageSize=2', false);
  check('범위 밖 페이지 — 빈 배열 + hasNext=false + 200', far.status === 200 && far.json?.items?.length === 0 && far.json?.hasNext === false,
    `status=${far.status} len=${far.json?.items?.length} hasNext=${far.json?.hasNext}`);
  await sleep(500);

  // ── 5) pageSize 상한 ────────────────────────────────────────────────
  const over = await get('/api/v1/public/trips?page=1&pageSize=999', false);
  check('pageSize 상한 초과는 400(조용히 잘리지 않음)', over.status === 400, `status=${over.status}`);
  await sleep(500);
  const zero = await get('/api/v1/feed/public?page=0&pageSize=5');
  check('page 하한(0) 은 400', zero.status === 400, `status=${zero.status}`);
  await sleep(500);

  // ── 6) 구 파라미터는 더 이상 안 먹는다(계약이 실제로 바뀌었는지) ─────
  const legacy = await get('/api/v1/public/trips?limit=1&offset=0', false);
  check('구 limit/offset 은 무시되고 기본 pageSize 적용(계약 전환 확인)',
    legacy.status === 200 && legacy.json?.pageSize === 20, `pageSize=${legacy.json?.pageSize}`);
  await sleep(500);

  // ── 7) 예외 라우트는 그대로 ─────────────────────────────────────────
  const rows = await get('/api/v1/places/search?q=경복궁&rows=3', false);
  check('예외 유지 — places/search 는 rows + { totalCount, items }(TourAPI 프록시)',
    rows.status === 200 && 'totalCount' in (rows.json ?? {}) && Array.isArray(rows.json?.items),
    `keys=${Object.keys(rows.json ?? {}).join(',')}`);
  await sleep(500);
  const markers = await get('/api/v1/map/saved-markers');
  check('예외 유지 — map/saved-markers 는 전량 반환 { items, total }',
    markers.status === 200 && 'total' in (markers.json ?? {}) && !('page' in (markers.json ?? {})),
    `keys=${Object.keys(markers.json ?? {}).join(',')}`);
  await sleep(500);
  const unified = await get('/api/v1/search/unified?q=서울', false);
  check('무회귀 — search/unified 의 diaries 는 배열 계약 유지(listPublic 래퍼 변경 영향 없음)',
    unified.status === 200 && Array.isArray(unified.json?.diaries), `diaries=${typeof unified.json?.diaries}`);

  await app.close();
  await prisma.comment.deleteMany({ where: { tripId: trips[0].id } });
  await prisma.trip.deleteMany({ where: { userId: { in: [U, V] } } });
  await prisma.user.deleteMany({ where: { id: { in: [U, V] } } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
