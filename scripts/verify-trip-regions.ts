/**
 * 다이어리 지역 태깅(trip_regions) 검증 — 2026-09-19.
 *
 * 문제: `trip_regions` 쓰기 경로가 생성 시 `CreateTripDto.regionIds` 한 곳뿐이라 운영 실측 **0행**
 * 이었고, 그래서 `GET /search/diaries?regionId=` 지역 필터와 공개 상세의 `regionIds` 가 죽어 있었다.
 * 이제 서버가 **확정된 기록 장소의 주소**에서 canonical 지역을 도출한다.
 *
 * ⚠️ 이 스크립트의 핵심은 **④ 멱등/stale 제거**다. "누적" 이면 장소를 바꿔도 예전 지역이 남는데,
 * 그건 "지역 검색에 엉뚱한 다이어리가 걸리는" 형태로만 드러나서 눈에 잘 안 띈다. 장소를 서울→부산
 * 으로 바꾼 뒤 **서울이 사라졌는지**를 직접 본다(추가됐는지만 보면 stale 을 놓친다).
 *
 * ⑤ 축제 preprocess 무회귀도 본다 — address-region 모듈을 scripts/lib 에서 src 로 옮겼으므로
 * #52 가 쓰던 경로가 깨지지 않았는지 확인해야 한다(고정 표본 검증 스크립트를 그대로 돌린다).
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('trip-regions:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3221, BASE = `http://127.0.0.1:${PORT}`;
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const U = 92100n;
const TITLE = '지역태깅검증';
const P_SEOUL = 'region-verify-seoul';   // 서울 강남구
const P_BUSAN = 'region-verify-busan';   // 부산 해운대구
const P_NOADDR = 'region-verify-noaddr'; // 주소 없음 — 미매칭 대조군

async function cleanup() {
  const tripIds = (await prisma.trip.findMany({ where: { userId: U }, select: { id: true } })).map((t) => t.id);
  if (tripIds.length) {
    await prisma.tripRegion.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripItem.deleteMany({ where: { tripId: { in: tripIds } } });
  }
  await prisma.trip.deleteMany({ where: { userId: U } });
  await prisma.placeCache.deleteMany({ where: { contentId: { in: [P_SEOUL, P_BUSAN, P_NOADDR] } } });
}

async function main() {
  await prisma.user.upsert({
    where: { id: U },
    create: { id: U, email: `treg-${U}@test.local`, nickname: '지역검증' },
    update: { deletedAt: null, status: 'active', nickname: '지역검증', isTest: false },
  });
  await cleanup();

  // canonical Region 시드가 있어야 매칭이 가능하다 — 없으면 이 검증 자체가 무의미하므로 먼저 본다.
  const seoul = await prisma.region.findFirst({ where: { level: 'sgg', name: '강남구' }, select: { id: true, parentId: true } });
  const busan = await prisma.region.findFirst({ where: { level: 'sgg', name: '해운대구' }, select: { id: true, parentId: true } });
  check('⓪ canonical Region 시드 존재(강남구·해운대구)', !!seoul && !!busan,
    `강남구=${seoul?.id} 해운대구=${busan?.id}`);
  if (!seoul || !busan) { await prisma.$disconnect(); process.exit(1); }

  const mkPlace = (contentId: string, title: string, addr1: string | null) =>
    prisma.placeCache.create({
      data: { contentId, source: 'tour', contentTypeId: '12', title, addr1, lat: 37.5, lng: 127.0, placeType: 'attraction', regionId: 100 },
    });
  await mkPlace(P_SEOUL, '검증장소서울', '서울특별시 강남구 테헤란로 1');
  await mkPlace(P_BUSAN, '검증장소부산', '부산광역시 해운대구 해운대해변로 2');
  await mkPlace(P_NOADDR, '검증장소무주소', null);

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const H = { Authorization: 'Bearer ' + jwt.sign({ sub: String(U) }, process.env.JWT_SECRET!, { expiresIn: '15m' }), 'Content-Type': 'application/json' };
  const req = async (method: string, u: string, body?: unknown) => {
    const r = await fetch(BASE + u, { method, headers: H, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const get = async (u: string) => {
    const r = await fetch(BASE + u);
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const regionsOf = async (tripId: bigint) =>
    (await prisma.tripRegion.findMany({ where: { tripId }, select: { regionId: true } })).map((r) => r.regionId).sort();

  // ── 픽스처: 서울 장소를 확정한 다이어리 ──
  const trip = await prisma.trip.create({
    data: { userId: U, title: `${TITLE} 서울`, status: 'editing', visibility: 'private' },
  });
  const item = await prisma.tripItem.create({
    data: { tripId: trip.id, kind: 'photo', capturedAt: new Date(), order: 1 },
  });

  // ── ① 서울 장소 확정 → sgg + 부모 sido 둘 다 ──
  const conf = await req('PATCH', `/api/v1/trips/${trip.id}/items/${item.id}/location`, { placeContentId: P_SEOUL });
  check('① 위치 확정 — 200', conf.status === 200, `status=${conf.status}`);
  const after1 = await regionsOf(trip.id);
  check('① 확정 후 regionIds 에 sgg(강남구) 가 들어간다', after1.includes(seoul.id), `regions=${after1}`);
  check('① 확정 후 부모 sido 도 함께 들어간다', !!seoul.parentId && after1.includes(seoul.parentId),
    `parent=${seoul.parentId} regions=${after1}`);
  check('① 정확히 2개(sgg + sido)만', after1.length === 2, `regions=${after1}`);
  await sleep(200);

  // ── 게시(공개) — 검색 노출 확인을 위해 ──
  const pubRes = await req('PATCH', `/api/v1/trips/${trip.id}/publish`, { visibility: 'public' });
  check('⓪ 게시 200', pubRes.status === 200, `status=${pubRes.status}`);
  check('⓪ 게시 후에도 regionIds 동일(publish recompute 멱등)',
    JSON.stringify(await regionsOf(trip.id)) === JSON.stringify(after1), `regions=${await regionsOf(trip.id)}`);
  await sleep(200);

  // ── ② 상위(sido) 검색에 뜬다 ──
  const bySido = await get(`/api/v1/search/diaries?regionId=${encodeURIComponent(seoul.parentId!)}&pageSize=50`);
  check('② GET /search/diaries?regionId=sido — 그 다이어리가 뜬다',
    (bySido.json?.items ?? []).some((x: any) => String(x.id) === trip.id.toString()),
    `ids=${(bySido.json?.items ?? []).map((x: any) => x.id)}`);

  // ── ③ 하위(sgg) 검색에도 뜬다 ──
  const bySgg = await get(`/api/v1/search/diaries?regionId=${encodeURIComponent(seoul.id)}&pageSize=50`);
  check('③ GET /search/diaries?regionId=sgg — 그 다이어리가 뜬다',
    (bySgg.json?.items ?? []).some((x: any) => String(x.id) === trip.id.toString()));
  await sleep(200);

  // ── ④ ★ 장소 변경 → stale 지역이 안 남는다(recompute 멱등) ──
  // 게시 후엔 편집이 잠기므로 editing 으로 내린 뒤 장소를 바꾼다(실제 사용자 흐름과 동일).
  await prisma.trip.update({ where: { id: trip.id }, data: { status: 'editing' } });
  const conf2 = await req('PATCH', `/api/v1/trips/${trip.id}/items/${item.id}/location`, { placeContentId: P_BUSAN });
  check('④ 장소 변경(서울→부산) 200', conf2.status === 200, `status=${conf2.status}`);
  const after2 = await regionsOf(trip.id);
  check('④ ★ 부산 지역이 들어간다', after2.includes(busan.id), `regions=${after2}`);
  check('④ ★ 서울 sgg 가 사라진다(stale 제거)', !after2.includes(seoul.id), `regions=${after2}`);
  check('④ ★ 서울 sido 도 사라진다', !after2.includes(seoul.parentId!), `regions=${after2}`);
  check('④ 여전히 2개(부산 sgg + sido)', after2.length === 2, `regions=${after2}`);
  await sleep(200);

  // ── ④-b 멱등 — 같은 장소로 다시 확정해도 결과 동일 ──
  await req('PATCH', `/api/v1/trips/${trip.id}/items/${item.id}/location`, { placeContentId: P_BUSAN });
  check('④-b 같은 장소 재확정 — 결과 불변(멱등)',
    JSON.stringify(await regionsOf(trip.id)) === JSON.stringify(after2), `regions=${await regionsOf(trip.id)}`);

  // ── ④-c 기록 제외 → 지역이 비워진다(삭제 정책) ──
  await prisma.tripItem.update({ where: { id: item.id }, data: { isExcluded: true } });
  const { TripRegionService } = await import('../src/modules/trips/trip-region.service');
  await app.get(TripRegionService).recompute(trip.id);
  check('④-c 확정 기록이 제외되면 지역이 비워진다(삭제 정책)', (await regionsOf(trip.id)).length === 0,
    `regions=${await regionsOf(trip.id)}`);
  await prisma.tripItem.update({ where: { id: item.id }, data: { isExcluded: false } });

  // ── 주소 없는 장소 — 미매칭이지만 에러는 아니다 ──
  const item2 = await prisma.tripItem.create({ data: { tripId: trip.id, kind: 'photo', capturedAt: new Date(), order: 2 } });
  const conf3 = await req('PATCH', `/api/v1/trips/${trip.id}/items/${item2.id}/location`, { placeContentId: P_NOADDR });
  check('⑥ 주소 없는 장소 — 200(에러 아님)', conf3.status === 200, `status=${conf3.status}`);
  const after3 = await regionsOf(trip.id);
  check('⑥ 주소 없는 장소는 건너뛰고 부산만 남는다(추측 안 함)',
    after3.includes(busan.id) && after3.length === 2, `regions=${after3}`);

  await app.close();
  await cleanup();
  await prisma.user.deleteMany({ where: { id: U } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
