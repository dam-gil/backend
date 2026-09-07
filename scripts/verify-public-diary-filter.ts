/**
 * 공개 다이어리 status 누출 회귀 검증 — 2026-09-07.
 *
 * 사고 내용: `TripsService.create()` 가 "공개로 시작"하면 생성 시점에 `visibility='public'` +
 * `publishedAt=now()` 를 박는데 **status 는 기본값 `recording`** 이다. 그런데 공개 조회 5곳 중
 * 4곳이 `status` 를 안 봐서 **임시저장(미완성) 다이어리가 공개 목록·상세·검색·피드로 노출**됐다.
 *
 * ⚠️ 이 픽스처가 핵심이다: **public + publishedAt 있음 + status=recording**.
 * 기존 verify 들이 "completed 인 공개 다이어리"만 만들어서 이 케이스를 통과시켜 버렸다.
 * 여기서는 완성본 1건과 미완성본 1건을 나란히 두고, **완성만 나오고 미완성은 안 나오는지**를 본다
 * (미완성이 안 나오는 것만 보면 "원래 아무것도 안 나오는" 버그를 못 잡는다).
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('public-diary:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3212, BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL + '&pgbouncer=true' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const U = 91200n;

/** 이 스크립트가 만든 trip·tripItem 만 지운다(자식 먼저). §3-2 라 관계 필터를 못 쓰므로 id 를 모은다. */
async function cleanup() {
  const tripIds = (await prisma.trip.findMany({ where: { userId: U }, select: { id: true } })).map((t) => t.id);
  if (tripIds.length) await prisma.tripItem.deleteMany({ where: { tripId: { in: tripIds } } });
  await prisma.trip.deleteMany({ where: { userId: U } });
}

async function main() {
  await prisma.user.upsert({
    where: { id: U },
    create: { id: U, email: 'diary-filter@test.local', nickname: '누출검증' },
    update: { deletedAt: null, status: 'active', nickname: '누출검증' },
  });
  // §3-2 스칼라 FK 정책이라 `trip:` 관계 필터가 없다 — id 를 모아서 지운다.
  await cleanup();

  const PLACE = 'diary-filter-place';
  await prisma.placeCache.upsert({
    where: { contentId: PLACE },
    create: { contentId: PLACE, source: 'tour', contentTypeId: '12', title: '누출검증장소', addr1: '서울', lat: 37.5, lng: 127.0, placeType: 'attraction', regionId: 100 },
    update: {},
  });

  // 완성본 — 모든 경로에 나와야 한다(대조군)
  const done = await prisma.trip.create({
    data: { userId: U, title: '누출검증 완성다이어리', status: 'completed', visibility: 'public', publishedAt: new Date(), areaCode: 1 },
  });
  // 미완성본 — create() 가 실제로 만드는 모양 그대로: public + publishedAt 있음 + status=recording
  const draft = await prisma.trip.create({
    data: { userId: U, title: '누출검증 임시저장다이어리', status: 'recording', visibility: 'public', publishedAt: new Date(), areaCode: 1 },
  });
  for (const t of [done, draft]) {
    await prisma.tripItem.create({ data: { tripId: t.id, kind: 'photo', capturedAt: new Date(), order: 1, placeContentId: PLACE } });
  }

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);
  const H = { Authorization: 'Bearer ' + jwt.sign({ sub: String(U) }, process.env.JWT_SECRET!, { expiresIn: '15m' }) };
  const get = async (u: string, auth = false) => {
    const r = await fetch(BASE + u, auth ? { headers: H } : undefined);
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const ids = (arr: any[]) => (arr ?? []).map((x) => String(x.id ?? x.tripId));
  const D = done.id.toString(), R = draft.id.toString();

  // ① listPublic — 비인증 공개 목록
  const list = await get('/api/v1/public/trips?pageSize=50');
  check('① listPublic — 완성 다이어리는 나온다', ids(list.json?.items).includes(D), `ids=${ids(list.json?.items)}`);
  check('① listPublic — 미완성(status=recording)은 안 나온다', !ids(list.json?.items).includes(R));
  await sleep(500);

  // ② getPublic — 비인증 공개 상세
  const okDetail = await get(`/api/v1/public/trips/${D}`);
  check('② getPublic — 완성 다이어리는 200', okDetail.status === 200, `status=${okDetail.status}`);
  await sleep(500);
  const draftDetail = await get(`/api/v1/public/trips/${R}`);
  check('② getPublic — 미완성은 404(존재 노출 안 함)', draftDetail.status === 404, `status=${draftDetail.status}`);
  await sleep(500);

  // ③ searchDiaries
  const s = await get(`/api/v1/search/diaries?q=${encodeURIComponent('누출검증')}&pageSize=50`);
  check('③ searchDiaries — 완성 다이어리는 검색된다', ids(s.json?.items).includes(D), `ids=${ids(s.json?.items)}`);
  check('③ searchDiaries — 미완성은 검색 안 된다', !ids(s.json?.items).includes(R));
  await sleep(500);

  // ④ publicFeed
  const feed = await get('/api/v1/feed/public?pageSize=50', true);
  check('④ publicFeed — 완성 다이어리는 나온다', ids(feed.json?.items).includes(D), `ids=${ids(feed.json?.items)}`);
  check('④ publicFeed — 미완성은 안 나온다', !ids(feed.json?.items).includes(R));
  await sleep(500);

  // ⑤ relatedTrips(지도 관련 다이어리) — 원래 안전했던 곳. 단일 소스 수렴 후에도 동일한지 확인
  const rel = await get(`/api/v1/map/places/${PLACE}/diaries?pageSize=50`, true);
  check('⑤ relatedTrips — 완성 다이어리는 나온다', ids(rel.json?.items).includes(D), `ids=${ids(rel.json?.items)}`);
  check('⑤ relatedTrips — 미완성은 안 나온다', !ids(rel.json?.items).includes(R));
  await sleep(500);
  const detail = await get(`/api/v1/map/places/${PLACE}`, true);
  check('⑤ diaryCount — 미완성을 세지 않는다(목록 길이와 일치)', detail.json?.diaryCount === (rel.json?.items?.length ?? -1),
    `count=${detail.json?.diaryCount} listLen=${rel.json?.items?.length}`);
  await sleep(500);

  // ⑥ #2 — userId 필터
  const mine = await get(`/api/v1/public/trips?userId=${U}&pageSize=50`);
  check('⑥ userId 필터 — 그 사용자의 완성 다이어리만', ids(mine.json?.items).includes(D) && !ids(mine.json?.items).includes(R),
    `ids=${ids(mine.json?.items)}`);
  await sleep(500);
  const other = await get('/api/v1/public/trips?userId=99999999&pageSize=50');
  check('⑥ userId 필터 — 다른 사용자면 빈 목록 + 200', other.status === 200 && (other.json?.items?.length ?? -1) === 0,
    `status=${other.status} len=${other.json?.items?.length}`);
  await sleep(500);
  const bad = await get('/api/v1/public/trips?userId=abc');
  check('⑥ userId 검증 — 숫자가 아니면 400', bad.status === 400, `status=${bad.status}`);

  await app.close();
  await cleanup();
  await prisma.user.deleteMany({ where: { id: U } });
  await prisma.placeCache.deleteMany({ where: { contentId: PLACE } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
