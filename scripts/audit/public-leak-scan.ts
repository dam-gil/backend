/**
 * 공개(비인증) 응답에 내부 전용 필드가 섞여 나가는지 재귀적으로 훑는다.
 *
 * 최상위 키만 보면 items[] 안에 숨은 누출을 놓치므로 응답 트리를 전부 내려가며 검사한다.
 * 읽기 전용 — GET 만 호출하고, 검사용 픽스처는 만들었다가 끝나면 지운다(순증 0).
 */
import * as path from 'path';
const DIST = path.join(__dirname, '..', '..', 'dist', 'src');
/* eslint-disable @typescript-eslint/no-var-requires */
require(path.join(DIST, 'config', 'load-env'));
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { AppModule } = require(path.join(DIST, 'app.module'));
const { PrismaClient } = require('@prisma/client');

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3199, BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 공개 응답에 나가면 안 되는 필드. 등급: leak=내부구조·식별자 노출, audit=감사용 타임스탬프(판단 필요) */
const FORBIDDEN: Record<string, 'leak' | 'audit'> = {
  isDeleted: 'leak', deletedAt: 'leak', tokenVersion: 'leak', passwordHash: 'leak',
  password: 'leak', kakaoId: 'leak', providerId: 'leak', tokenHash: 'leak',
  refreshToken: 'leak', storageKey: 'leak', thumbKey: 'leak', ownerId: 'leak',
  reporterId: 'leak', blockerId: 'leak', blockedId: 'leak', email: 'leak',
  userId: 'leak', status: 'audit', updatedAt: 'audit', createdAt: 'audit',
};

type Hit = { field: string; grade: string; at: string; sample: unknown };

/**
 * 검사한 객체 수를 세어 둔다 — "누출 0건"이 정말 깨끗한 건지, 그냥 **검사할 데이터가 없어서**
 * 아무것도 못 본 건지(위음성) 구분하기 위해서다. inspected===0 이면 그 라우트는 판정 불가다.
 */
let inspected = 0;
function scan(node: unknown, at = '$', out: Hit[] = [], depth = 0): Hit[] {
  if (depth > 8 || node === null || typeof node !== 'object') return out;
  if (!Array.isArray(node)) inspected++;
  if (Array.isArray(node)) {
    if (node.length) scan(node[0], `${at}[0]`, out, depth + 1); // 배열은 첫 원소만(구조는 동일)
    return out;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (FORBIDDEN[k]) out.push({ field: k, grade: FORBIDDEN[k], at: `${at}.${k}`, sample: v });
    scan(v, `${at}.${k}`, out, depth + 1);
  }
  return out;
}

async function main() {
  const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL + '&pgbouncer=true' });
  const U = 90800n;
  await prisma.user.upsert({
    where: { id: U },
    create: { id: U, email: `leak-scan@test.local`, nickname: '누출점검' },
    update: { deletedAt: null, status: 'active', nickname: '누출점검' },
  });
  const trip = await prisma.trip.create({
    data: { userId: U, title: '누출점검 공개여행', status: 'completed', visibility: 'public', publishedAt: new Date(), areaCode: 32 },
  });
  await prisma.tripItem.create({ data: { tripId: trip.id, kind: 'photo', capturedAt: new Date(), order: 1 } });

  // 상세 라우트도 검사하려면 조회 가능한 대상이 실제로 있어야 한다(빈 응답이면 판정 불가).
  const today = new Date();
  const later = new Date(Date.now() + 30 * 86400000);
  await prisma.festival.upsert({
    where: { externalId: 'leak-fest-1' },
    create: {
      id: 'festival:leak-fest-1', externalId: 'leak-fest-1', name: '누출점검축제',
      address: '서울', eventStartDate: today, eventEndDate: later,
    },
    update: { eventStartDate: today, eventEndDate: later },
  });
  await prisma.placeCache.upsert({
    where: { contentId: 'leak-place-1' },
    create: {
      contentId: 'leak-place-1', source: 'tour', contentTypeId: '12', title: '누출점검장소',
      addr1: '서울', lat: 37.5, lng: 127.0, placeType: 'attraction',
    },
    update: {},
  });
  const doc = await prisma.serviceDocument.findFirst({ where: { isActive: true } });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const ROUTES = [
    '/health',
    '/api/v1/meta/areas',
    '/api/v1/meta/categories',
    '/api/v1/settings',
    '/api/v1/public/trips',
    `/api/v1/public/trips/${trip.id}`,
    '/api/v1/search/regions?q=서울',
    '/api/v1/search/region-filters',
    '/api/v1/search/diaries?q=누출점검',
    '/api/v1/search/users?q=누출점검',
    '/api/v1/search/festivals?q=축제',
    '/api/v1/search/unified?q=서울',
    '/api/v1/festivals/db?rows=3',
    '/api/v1/places/leak-place-1',
    ...(doc ? [`/api/v1/settings/documents/${doc.documentType}`] : []),
    '/api/v1/places/search?q=경복궁&rows=3',
    '/api/v1/places/nearby?lat=37.5&lng=127.0&rows=3',
    '/api/v1/courses?rows=3',
  ];

  const report: { route: string; status: number; hits: Hit[]; keys: string[]; inspected: number }[] = [];
  for (const r of ROUTES) {
    const res = await fetch(BASE + r);
    const body = await res.json().catch(() => null);
    inspected = 0;
    const hits = scan(body);
    const inspectedCount = inspected;
    const top = Array.isArray(body) ? Object.keys(body[0] ?? {}) : Object.keys(body ?? {});
    report.push({ route: r, status: res.status, hits, keys: top, inspected: inspectedCount });
    await sleep(550);
  }

  console.log('\n════ 공개 응답 내부필드 누출 스캔 ════');
  let leakCount = 0;
  for (const row of report) {
    const leaks = row.hits.filter((h) => h.grade === 'leak');
    const audits = row.hits.filter((h) => h.grade === 'audit');
    leakCount += leaks.length;
    const mark = leaks.length ? '🔴' : row.inspected === 0 ? '⚠️' : audits.length ? '🟡' : '✅';
    console.log(`\n${mark} [${row.status}] ${row.route}  (검사한 객체 ${row.inspected}개)`);
    if (row.inspected === 0) { console.log('    ⚠️ 판정 불가 — 응답에 검사할 객체가 없다(데이터 0건)'); continue; }
    if (!leaks.length && !audits.length) { console.log('    누출 없음'); continue; }
    for (const h of leaks) console.log(`    🔴 LEAK  ${h.at} = ${JSON.stringify(h.sample)?.slice(0, 60)}`);
    for (const h of audits) console.log(`    🟡 audit ${h.at} = ${JSON.stringify(h.sample)?.slice(0, 60)}`);
  }
  console.log(`\n총 LEAK 등급 ${leakCount}건`);
  require('fs').writeFileSync('/tmp/public-leak.json', JSON.stringify(report, null, 2));

  await app.close();
  await prisma.tripItem.deleteMany({ where: { tripId: trip.id } });
  await prisma.trip.deleteMany({ where: { userId: U } });
  await prisma.festival.deleteMany({ where: { externalId: 'leak-fest-1' } });
  await prisma.placeCache.deleteMany({ where: { contentId: 'leak-place-1' } });
  await prisma.user.deleteMany({ where: { id: U } });
  await prisma.$disconnect();
  process.exit(0);
}
void main();
