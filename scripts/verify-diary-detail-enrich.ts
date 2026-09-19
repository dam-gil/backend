/**
 * 다이어리 상세 장소·일자·사진 노출 검증 — 2026-09-19.
 *
 * 증상: 앱 다이어리 상세가 "장소 미지정" 으로 보이고 일자 표시가 이상했다.
 * 원인(서버 쪽): `GET /trips/{id}`(timeline) 응답이
 *   · 장소를 **id(`kakao_…`)만** 주고 이름이 없었다 → 앱이 그릴 게 없어 "미지정"
 *   · `mediaUrl` 이 없어 item 마다 GET /media/{id} 를 따로 불러야 사진이 떴다
 *   · `dayNumber` 가 없어 /daily-course 를 별도로 합쳐야 일자 그룹이 나왔다
 * 공개 상세는 반대로 `confirmedPlaceContentId` 자체가 select 화이트리스트에 없어 장소가 아예 안 나갔다.
 *
 * ⚠️ 핵심 검사 2개:
 *   ① **확정 장소 우선** — 위치 확정은 confirmedPlaceContentId 에 저장되고 placeContentId 는 null 로
 *      남는다. placeName 이 placeContentId 만 보면 확정한 장소가 여전히 안 보인다(원래 증상 재현).
 *   ② **소유자 mediaUrl 은 private/300s** — 공개 경로(3600/public) 상수를 복사하면 초안·비공개
 *      다이어리의 사진 URL 이 캐시가능한 형태로 샌다.
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('diary-detail:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3222, BASE = `http://127.0.0.1:${PORT}`;
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const U = 92200n;
const P_CONFIRM = 'detail-enrich-confirmed'; // 확정 장소(이름 있음)
const P_AUTO = 'detail-enrich-auto';         // 자동매칭 장소(이름 있음)
const P_GHOST = 'detail-enrich-ghost';       // place_cache 에 없는 id — placeName null 대조군

async function cleanup() {
  const tripIds = (await prisma.trip.findMany({ where: { userId: U }, select: { id: true } })).map((t) => t.id);
  if (tripIds.length) {
    await prisma.tripDailyCourse.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripRegion.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.media.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripItem.deleteMany({ where: { tripId: { in: tripIds } } });
  }
  await prisma.media.deleteMany({ where: { ownerId: U } });
  await prisma.trip.deleteMany({ where: { userId: U } });
  await prisma.placeCache.deleteMany({ where: { contentId: { in: [P_CONFIRM, P_AUTO] } } });
}

async function main() {
  await prisma.user.upsert({
    where: { id: U },
    create: { id: U, email: `dde-${U}@test.local`, nickname: '상세검증' },
    update: { deletedAt: null, status: 'active', nickname: '상세검증', isTest: false },
  });
  await cleanup();

  const mkPlace = (contentId: string, title: string) =>
    prisma.placeCache.create({
      data: { contentId, source: 'kakao', contentTypeId: null, title, addr1: '제주특별자치도 제주시 테스트로 1', lat: 33.5, lng: 126.53, placeType: 'cafe', regionId: 3900 },
    });
  await mkPlace(P_CONFIRM, '확정된카페');
  await mkPlace(P_AUTO, '자동매칭식당');

  const trip = await prisma.trip.create({
    data: { userId: U, title: '상세검증 다이어리', status: 'editing', visibility: 'private', startDate: new Date('2026-09-07') },
  });

  // item A — 확정 장소만(placeContentId 는 null) ← 원래 증상 재현 지점
  const itemA = await prisma.tripItem.create({
    data: { tripId: trip.id, kind: 'photo', capturedAt: new Date('2026-09-07T03:00:00Z'), order: 1, confirmedPlaceContentId: P_CONFIRM },
  });
  const mediaA = await prisma.media.create({
    data: { ownerId: U, tripId: trip.id, tripItemId: itemA.id, mime: 'image/jpeg', status: 'ready', storageKey: `media/${U}/a/original.jpg`, thumbKey: `media/${U}/a/thumb.jpg` },
  });
  // item B — 자동매칭만
  const itemB = await prisma.tripItem.create({
    data: { tripId: trip.id, kind: 'photo', capturedAt: new Date('2026-09-08T03:00:00Z'), order: 2, placeContentId: P_AUTO },
  });
  await prisma.media.create({
    data: { ownerId: U, tripId: trip.id, tripItemId: itemB.id, mime: 'image/jpeg', status: 'ready', storageKey: `media/${U}/b/original.jpg`, thumbKey: `media/${U}/b/thumb.jpg` },
  });
  // item C — place_cache 에 없는 장소 + 미디어 없음(둘 다 null 대조군)
  const itemC = await prisma.tripItem.create({
    data: { tripId: trip.id, kind: 'photo', capturedAt: new Date('2026-09-08T05:00:00Z'), order: 3, confirmedPlaceContentId: P_GHOST },
  });
  // 일자 코스 — A=1일차, B=2일차 (C 는 코스 없음 → dayNumber null 대조군)
  await prisma.tripDailyCourse.createMany({
    data: [
      { tripId: trip.id, dayNumber: 1, tripItemId: itemA.id, placeContentId: P_CONFIRM, placeNameSnapshot: '확정된카페', visitOrder: 1 },
      { tripId: trip.id, dayNumber: 2, tripItemId: itemB.id, placeContentId: P_AUTO, placeNameSnapshot: '자동매칭식당', visitOrder: 1 },
    ],
  });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const H = { Authorization: 'Bearer ' + jwt.sign({ sub: String(U) }, process.env.JWT_SECRET!, { expiresIn: '15m' }) };
  const get = async (u: string, auth = true) => {
    const r = await fetch(BASE + u, auth ? { headers: H } : undefined);
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };

  // ── (a) 소유자 timeline ──
  const tl = await get(`/api/v1/trips/${trip.id}`);
  check('(a) GET /trips/:id — 200', tl.status === 200, `status=${tl.status}`);
  const byId = new Map((tl.json?.items ?? []).map((x: any) => [String(x.id), x]));
  const A = byId.get(itemA.id.toString()) as any;
  const Bb = byId.get(itemB.id.toString()) as any;
  const C = byId.get(itemC.id.toString()) as any;

  check('(a) ★ 확정 장소의 placeName 이 온다(확정 우선 — 원래 증상 지점)', A?.placeName === '확정된카페',
    `placeName=${A?.placeName}`);
  check('(a) 자동매칭 장소의 placeName 도 온다', Bb?.placeName === '자동매칭식당', `placeName=${Bb?.placeName}`);
  check('(a) place_cache 에 없는 장소는 placeName null(추측 안 함)', C?.placeName === null, `placeName=${C?.placeName}`);
  check('(a) confirmedPlaceContentId 는 그대로 유지(무회귀)', A?.confirmedPlaceContentId === P_CONFIRM);

  check('(a) mediaUrl 이 온다', typeof A?.mediaUrl === 'string' && A.mediaUrl.length > 0,
    `mediaUrl=${String(A?.mediaUrl).slice(0, 50)}`);
  check('(a) 미디어 없는 item 은 mediaUrl null', C?.mediaUrl === null, `mediaUrl=${C?.mediaUrl}`);
  check('(a) mediaId 도 유지(무회귀)', A?.mediaId === mediaA.id.toString(), `mediaId=${A?.mediaId}`);

  check('(a) ★ dayNumber 가 온다 — A=1, B=2', A?.dayNumber === 1 && Bb?.dayNumber === 2,
    `A=${A?.dayNumber} B=${Bb?.dayNumber}`);
  check('(a) 코스에 없는 item 은 dayNumber null', C?.dayNumber === null, `dayNumber=${C?.dayNumber}`);
  check('(a) visitOrder 도 함께 온다', A?.visitOrder === 1);

  // ── ★ 소유자 mediaUrl 은 private/300s (공개 상수 복사 금지) ──
  if (typeof A?.mediaUrl === 'string') {
    const q = new URL(A.mediaUrl).searchParams;
    check('(a) ★ mediaUrl TTL 300초(공개 3600 아님)', q.get('X-Amz-Expires') === '300', `exp=${q.get('X-Amz-Expires')}`);
    check('(a) ★ mediaUrl Cache-Control private', (q.get('response-cache-control') ?? '').includes('private'),
      `cc=${q.get('response-cache-control')}`);
    check('(a) detail(1080px) 파생본', new URL(A.mediaUrl).pathname.endsWith('/detail.jpg'),
      `path=${new URL(A.mediaUrl).pathname}`);
  }

  // ── (b) 공개 상세 ──
  await prisma.trip.update({
    where: { id: trip.id },
    data: { status: 'completed', visibility: 'public', publishedAt: new Date() },
  });
  const pub = await get(`/api/v1/public/trips/${trip.id}`, false);
  check('(b) 비인증 공개 상세 — 200', pub.status === 200, `status=${pub.status}`);
  const pubById = new Map((pub.json?.items ?? []).map((x: any) => [String(x.id), x]));
  const pA = pubById.get(itemA.id.toString()) as any;
  const pC = pubById.get(itemC.id.toString()) as any;
  // ⚠️ confirmedPlaceContentId 는 공개 금지 내부 필드다(verify-public-contract 차단 목록) —
  // 그래서 공개 응답에는 그 컬럼 대신 **placeContentId 를 확정본으로 채워** 내보낸다.
  check('(b) ★ 공개 응답에 confirmedPlaceContentId 는 없다(내부 필드 비노출 유지)',
    !Object.prototype.hasOwnProperty.call(pA ?? {}, 'confirmedPlaceContentId'),
    `keys=${Object.keys(pA ?? {}).join(',')}`);
  check('(b) ★ placeContentId 가 확정 장소로 채워진다', pA?.placeContentId === P_CONFIRM,
    `placeContentId=${pA?.placeContentId}`);
  check('(b) ★ 공개 item 에 placeName 이 실린다', pA?.placeName === '확정된카페', `placeName=${pA?.placeName}`);
  check('(b) 없는 장소는 공개에서도 placeName null', pC?.placeName === null, `placeName=${pC?.placeName}`);
  check('(b) 공개 mediaUrl 은 공개 TTL 3600(맥락이 다르다)',
    typeof pA?.mediaUrl === 'string' && new URL(pA.mediaUrl).searchParams.get('X-Amz-Expires') === '3600',
    `exp=${typeof pA?.mediaUrl === 'string' ? new URL(pA.mediaUrl).searchParams.get('X-Amz-Expires') : 'n/a'}`);

  await app.close();
  await cleanup();
  await prisma.user.deleteMany({ where: { id: U } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
