/**
 * GET /trips 목록 표지 URL 검증 — 2026-09-18.
 *
 * 회귀 내용: 마이페이지 다이어리 목록이 `coverThumbUrl`(200px 썸네일) 하나만 받아서, 프론트가
 * 합성해 올린 **완성 표지(renderedCoverMediaId)를 쓸 방법이 없었다** — /feed·/public/trips 에는
 * 이미 renderedCoverUrl 이 나가는데 소유자 본인 목록에만 빠져 있었다.
 *
 * ⚠️ 이 스크립트의 **핵심 검사는 TTL/Cache-Control** 이다.
 * /public/trips·/feed 의 presign 패턴을 복사하면서 공개 상수(PUBLIC_S3_PRESIGN_TTL_SECONDS=3600,
 * `public, max-age=3600`)까지 같이 복사하기 쉬운데, GET /trips 는 **비공개·초안 다이어리까지
 * 나오는 소유자 전용 목록**이라 그러면 비공개 표지 URL 이 1시간짜리 public-cacheable 로 샌다.
 * 반드시 S3_PRESIGN_TTL_SECONDS=300 + `private` 이어야 한다.
 * presignGet 이 X-Amz-Expires 와 response-cache-control 을 쿼리에 실어주므로 URL 만 보면 판정된다.
 *
 * 대조군도 둔다(verify-block-coverage 의 교훈): 표지가 **있는** 다이어리와 **없는** 다이어리를
 * 나란히 둬서 "전부 null" 또는 "전부 URL" 로 뭉개지지 않는지 함께 본다.
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('trips-cover:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3217, BASE = `http://127.0.0.1:${PORT}`;
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const U = 91700n;

async function cleanup() {
  const tripIds = (await prisma.trip.findMany({ where: { userId: U }, select: { id: true } })).map((t) => t.id);
  if (tripIds.length) await prisma.media.deleteMany({ where: { tripId: { in: tripIds } } });
  await prisma.media.deleteMany({ where: { ownerId: U } });
  await prisma.trip.deleteMany({ where: { userId: U } });
}

async function main() {
  await prisma.user.upsert({
    where: { id: U },
    create: { id: U, email: `cover-${U}@test.local`, nickname: '표지검증' },
    update: { deletedAt: null, status: 'active', nickname: '표지검증', isTest: false },
  });
  await cleanup();

  // ① 비공개 초안 + 표지 둘 다 있음 — TTL/Cache 검사의 주 대상(가장 민감한 조합)
  const draft = await prisma.trip.create({
    data: { userId: U, title: '표지검증 비공개초안', status: 'recording', visibility: 'private' },
  });
  const bg = await prisma.media.create({
    data: { ownerId: U, tripId: draft.id, mime: 'image/jpeg', status: 'ready', storageKey: `media/${U}/${draft.id}/bg/original.jpg`, thumbKey: `media/${U}/${draft.id}/bg/thumb.jpg` },
  });
  const rendered = await prisma.media.create({
    data: { ownerId: U, tripId: draft.id, mime: 'image/jpeg', status: 'ready', storageKey: `media/${U}/${draft.id}/rc/original.jpg`, thumbKey: `media/${U}/${draft.id}/rc/thumb.jpg` },
  });
  await prisma.trip.update({ where: { id: draft.id }, data: { coverMediaId: bg.id, renderedCoverMediaId: rendered.id } });

  // ② 대조군 — 표지가 아예 없는 다이어리(전부 null 이어야 함)
  const bare = await prisma.trip.create({
    data: { userId: U, title: '표지검증 표지없음', status: 'completed', visibility: 'public', publishedAt: new Date() },
  });

  // ③ 배경 표지만 있고 렌더 표지는 없는 다이어리(부분 null 판정)
  const bgOnly = await prisma.trip.create({
    data: { userId: U, title: '표지검증 배경만', status: 'completed', visibility: 'public', publishedAt: new Date() },
  });
  const bg2 = await prisma.media.create({
    data: { ownerId: U, tripId: bgOnly.id, mime: 'image/jpeg', status: 'ready', storageKey: `media/${U}/${bgOnly.id}/bg/original.jpg`, thumbKey: `media/${U}/${bgOnly.id}/bg/thumb.jpg` },
  });
  await prisma.trip.update({ where: { id: bgOnly.id }, data: { coverMediaId: bg2.id } });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const H = { Authorization: 'Bearer ' + jwt.sign({ sub: String(U) }, process.env.JWT_SECRET!, { expiresIn: '15m' }) };
  const r = await fetch(`${BASE}/api/v1/trips?pageSize=50`, { headers: H });
  const body = (await r.json().catch(() => null)) as any;
  check('⓪ GET /trips — 200', r.status === 200, `status=${r.status}`);
  const byId = new Map((body?.items ?? []).map((x: any) => [String(x.id), x]));
  const D = byId.get(draft.id.toString()) as any;
  const B = byId.get(bare.id.toString()) as any;
  const G = byId.get(bgOnly.id.toString()) as any;
  check('⓪ 세 다이어리가 모두 목록에 있다', !!D && !!B && !!G, `ids=${[...byId.keys()]}`);

  // ── 1. 필드 존재 + 값 ──
  check('① renderedCoverUrl 이 채워진다(회귀 대상)', typeof D?.renderedCoverUrl === 'string' && D.renderedCoverUrl.length > 0,
    `value=${String(D?.renderedCoverUrl).slice(0, 60)}`);
  check('① coverUrl 이 채워진다', typeof D?.coverUrl === 'string' && D.coverUrl.length > 0);
  check('① coverThumbUrl 은 그대로 유지된다(계약 축소 없음)', typeof D?.coverThumbUrl === 'string' && D.coverThumbUrl.length > 0);
  check('① 기존 필드 무회귀 — regionName/editStatus 유지',
    Object.prototype.hasOwnProperty.call(D ?? {}, 'regionName') && D?.editStatus === 'DRAFT', `editStatus=${D?.editStatus}`);

  // ── 2. 대조군 — 표지 없으면 전부 null(전부 URL 로 뭉개지지 않는지) ──
  check('② 대조군(표지 없음) — 세 필드 모두 null',
    B?.coverUrl === null && B?.renderedCoverUrl === null && B?.coverThumbUrl === null,
    `cover=${B?.coverUrl} rendered=${B?.renderedCoverUrl} thumb=${B?.coverThumbUrl}`);
  check('③ 배경만 있음 — coverUrl 은 있고 renderedCoverUrl 만 null',
    typeof G?.coverUrl === 'string' && G.coverUrl.length > 0 && G?.renderedCoverUrl === null,
    `cover=${typeof G?.coverUrl} rendered=${G?.renderedCoverUrl}`);

  // ── 3. ⭐ 핵심 — 비공개 TTL/Cache-Control (공개 상수 복사 금지) ──
  const q = (url: string, key: string) => new URL(url).searchParams.get(key);
  for (const [label, url] of [['renderedCoverUrl', D?.renderedCoverUrl], ['coverUrl', D?.coverUrl], ['coverThumbUrl', D?.coverThumbUrl]] as const) {
    if (typeof url !== 'string') { check(`④ ${label} — URL 이어야 함`, false); continue; }
    const exp = q(url, 'X-Amz-Expires');
    const cc = q(url, 'response-cache-control') ?? '';
    check(`④ ${label} — TTL 300초(공개 3600 아님)`, exp === '300', `X-Amz-Expires=${exp}`);
    check(`④ ${label} — Cache-Control private(공개 public 아님)`, cc.includes('private') && !cc.includes('public'), `cc=${cc}`);
  }

  // ── 4. 파생본 키가 list(480px) 인지 — 원본(1~2.5MB)을 목록에 깔면 스크롤이 느려진다 ──
  const path = (url: string) => new URL(url).pathname;
  check('⑤ renderedCoverUrl 은 list 파생본을 가리킨다', path(D.renderedCoverUrl).endsWith('/list.jpg'), `path=${path(D.renderedCoverUrl)}`);
  check('⑤ coverUrl 은 list 파생본을 가리킨다(사진)', path(D.coverUrl).endsWith('/list.jpg'), `path=${path(D.coverUrl)}`);
  check('⑤ coverThumbUrl 은 thumb 을 가리킨다(기존 동작)', path(D.coverThumbUrl).endsWith('/thumb.jpg'), `path=${path(D.coverThumbUrl)}`);

  await app.close();
  await cleanup();
  await prisma.user.deleteMany({ where: { id: U } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
