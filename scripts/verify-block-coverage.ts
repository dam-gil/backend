/**
 * 차단 필터 커버리지 검증 — 2026-09-17 (애플 재심사 대응).
 *
 * 사고 내용: `BlockFilterService.blockedIds()` 를 각 서비스가 **손으로 스프레드**해서 쓰는 구조라
 * 소비처가 feed/social/map 3곳에만 붙었고, **공개목록·검색·좋아요목록·저장목록 4곳에서 차단이
 * 전혀 안 먹었다**. 차단한 사용자의 다이어리가 `/public/trips`·`/search/diaries` 에 그대로 뜨고,
 * `/search/users` 에는 차단한 사용자 본인이 검색됐다.
 *
 * ⚠️ 픽스처 설계가 핵심이다 — **대조군(차단 안 한 작성자 C)을 나란히 둔다.**
 * "차단 대상이 안 보인다"만 확인하면 *원래 아무것도 안 나오는* 버그(필터가 과하게 걸려 전부 사라짐)를
 * 통과시켜 버린다(verify-public-diary-filter.ts 가 남긴 교훈). 매 항목에서 **B 는 사라지고 C 는 남는지**
 * 를 함께 본다.
 *
 * 양방향도 같이 본다: 차단은 "내가 차단한" + "나를 차단한" 양쪽이라, **D 가 나(A)를 차단한** 경우에도
 * D 의 콘텐츠가 A 에게 안 보여야 한다(A 는 D 를 차단한 적이 없다).
 *
 * 비인증 무회귀는 여기서도 보지만(⑦), 본 검증은 `npm run public-diary:verify` 를 **무수정으로**
 * 통과시키는 것이다 — 그쪽이 토큰 없이 `/public/trips`·`/search/diaries` 를 때리는 기존 계약 스위트다.
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('block-coverage:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3214, BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL + '&pgbouncer=true' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

// A=뷰어(심사관), B=A가 차단한 작성자, C=대조군(차단 안 함), D=A를 차단한 작성자(양방향 검증)
const A = 91400n, B = 91401n, C = 91402n, D = 91403n;
const USERS: [bigint, string][] = [[A, '차단검증뷰어'], [B, '차단검증피차단'], [C, '차단검증대조군'], [D, '차단검증역차단']];
const TITLE = '차단검증';

async function cleanup() {
  const ids = USERS.map(([id]) => id);
  const tripIds = (await prisma.trip.findMany({ where: { userId: { in: ids } }, select: { id: true } })).map((t) => t.id);
  if (tripIds.length) {
    await prisma.tripItem.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.like.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.savedDiary.deleteMany({ where: { tripId: { in: tripIds } } });
  }
  await prisma.trip.deleteMany({ where: { userId: { in: ids } } });
  await prisma.block.deleteMany({ where: { OR: [{ blockerId: { in: ids } }, { blockedId: { in: ids } }] } });
}

async function main() {
  for (const [id, nickname] of USERS) {
    await prisma.user.upsert({
      where: { id },
      create: { id, email: `block-${id}@test.local`, nickname },
      update: { deletedAt: null, status: 'active', nickname, isTest: false },
    });
  }
  await cleanup();

  // 작성자 3인이 각각 공개·완성 다이어리 1건 — 조건은 전부 동일하게 두고 "차단 여부"만 다르게 한다.
  const mk = (userId: bigint, label: string) =>
    prisma.trip.create({
      data: { userId, title: `${TITLE} ${label}`, status: 'completed', visibility: 'public', publishedAt: new Date(), areaCode: 1 },
    });
  const tripB = await mk(B, '피차단'), tripC = await mk(C, '대조군'), tripD = await mk(D, '역차단');

  // A 가 B/C/D 다이어리를 전부 좋아요·저장해 둔다 — 그래야 "차단 후 목록에서 빠지는지"를 볼 수 있다.
  for (const t of [tripB, tripC, tripD]) {
    await prisma.like.create({ data: { userId: A, tripId: t.id } });
    await prisma.savedDiary.create({ data: { userId: A, tripId: t.id } });
  }

  // 차단 관계: A→B (내가 차단), D→A (나를 차단 — 양방향 검증). C 는 아무 관계 없음(대조군).
  await prisma.block.create({ data: { blockerId: A, blockedId: B } });
  await prisma.block.create({ data: { blockerId: D, blockedId: A } });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const H = { Authorization: 'Bearer ' + jwt.sign({ sub: String(A) }, process.env.JWT_SECRET!, { expiresIn: '15m' }) };
  const get = async (u: string, auth = false) => {
    const r = await fetch(BASE + u, auth ? { headers: H } : undefined);
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const ids = (arr: any[]) => (arr ?? []).map((x) => String(x.id ?? x.tripId));
  /**
   * 목록 응답 가드 — 200 이 아니면 즉시 실패시킨다.
   * 이게 없으면 400(예: pageSize 상한 초과) 응답의 빈 items 를 "차단 필터가 잘 걸렸다"로 착각한다
   * (실제로 이 스크립트 초안이 pageSize=100 으로 전부 400 을 받고 통과할 뻔했다 — 목록 라우트 상한은 50).
   */
  const list200 = (name: string, r: { status: number; json: any }) => {
    if (r.status !== 200) check(`${name} — 응답이 200 이어야 함`, false, `status=${r.status}`);
    return r;
  };
  const TB = tripB.id.toString(), TC = tripC.id.toString(), TD = tripD.id.toString();
  const q = encodeURIComponent(TITLE);

  // ① /public/trips — 비인증 라우트에 OptionalJwtAuthGuard 를 붙인 핵심 케이스
  const list = list200('① /public/trips', await get('/api/v1/public/trips?pageSize=50', true));
  check('① /public/trips — 차단한 작성자(B) 다이어리가 사라진다', !ids(list.json?.items).includes(TB), `ids=${ids(list.json?.items)}`);
  check('① /public/trips — 대조군(C) 다이어리는 그대로 보인다', ids(list.json?.items).includes(TC));
  check('① /public/trips — 양방향: 나를 차단한 D 도 사라진다', !ids(list.json?.items).includes(TD));
  await sleep(300);

  // ② /public/trips/:id — 차단 작성자 상세는 404(존재 노출 방지, visibleTrip 과 같은 규약)
  const detB = await get(`/api/v1/public/trips/${TB}`, true);
  check('② /public/trips/:id — 차단한 작성자(B) 상세는 404', detB.status === 404, `status=${detB.status}`);
  const detC = await get(`/api/v1/public/trips/${TC}`, true);
  check('② /public/trips/:id — 대조군(C) 상세는 200', detC.status === 200, `status=${detC.status}`);
  const detD = await get(`/api/v1/public/trips/${TD}`, true);
  check('② /public/trips/:id — 양방향: 나를 차단한 D 상세도 404', detD.status === 404, `status=${detD.status}`);
  await sleep(300);

  // ③ /search/diaries
  const sd = list200('③ /search/diaries', await get(`/api/v1/search/diaries?q=${q}&pageSize=50`, true));
  check('③ /search/diaries — 차단한 작성자(B) 다이어리가 검색 안 된다', !ids(sd.json?.items).includes(TB), `ids=${ids(sd.json?.items)}`);
  check('③ /search/diaries — 대조군(C) 다이어리는 검색된다', ids(sd.json?.items).includes(TC));
  check('③ /search/diaries — 양방향: D 다이어리도 검색 안 된다', !ids(sd.json?.items).includes(TD));
  await sleep(300);

  // ④ /search/users — 축이 User.id (excludeBlockedUsers)
  const su = list200('④ /search/users', await get(`/api/v1/search/users?q=${encodeURIComponent('차단검증')}&pageSize=50`, true));
  const uids = (su.json?.items ?? []).map((x: any) => String(x.id));
  check('④ /search/users — 차단한 사용자(B) 가 검색 결과에 안 뜬다', !uids.includes(String(B)), `ids=${uids}`);
  check('④ /search/users — 대조군(C) 은 검색된다', uids.includes(String(C)));
  check('④ /search/users — 양방향: 나를 차단한 D 도 안 뜬다', !uids.includes(String(D)));
  await sleep(300);

  // ⑤ /likes/trips — $queryRaw 에 SQL 조각을 끼운 경로
  const lt = list200('⑤ /likes/trips', await get('/api/v1/likes/trips?pageSize=50', true));
  check('⑤ /likes/trips — 차단한 작성자(B) 다이어리가 사라진다', !ids(lt.json?.items).includes(TB), `ids=${ids(lt.json?.items)}`);
  check('⑤ /likes/trips — 대조군(C) 다이어리는 남는다(좋아요는 유지)', ids(lt.json?.items).includes(TC));
  check('⑤ /likes/trips — 양방향: D 다이어리도 사라진다', !ids(lt.json?.items).includes(TD));
  await sleep(300);

  // ⑥ /saves/trips
  const st = list200('⑥ /saves/trips', await get('/api/v1/saves/trips?pageSize=50', true));
  check('⑥ /saves/trips — 차단한 작성자(B) 다이어리가 사라진다', !ids(st.json?.items).includes(TB), `ids=${ids(st.json?.items)}`);
  check('⑥ /saves/trips — 대조군(C) 다이어리는 남는다(저장은 유지)', ids(st.json?.items).includes(TC));
  check('⑥ /saves/trips — 양방향: D 다이어리도 사라진다', !ids(st.json?.items).includes(TD));
  await sleep(300);

  // ⑦ 비인증 무회귀 — 토큰이 없으면 차단 개념이 없으므로 B·C·D 전부 보여야 한다(기존 계약 그대로).
  //    여기서 B 가 빠지면 비로그인 사용자에게까지 남의 차단이 새는 것이고, C 까지 빠지면 필터 과적용이다.
  const anon = list200('⑦ 비인증 /public/trips', await get('/api/v1/public/trips?pageSize=50'));
  check('⑦ 비인증 /public/trips — 무회귀(B·C·D 전부 보인다)',
    ids(anon.json?.items).includes(TB) && ids(anon.json?.items).includes(TC) && ids(anon.json?.items).includes(TD),
    `ids=${ids(anon.json?.items)}`);
  const anonSd = list200('⑦ 비인증 /search/diaries', await get(`/api/v1/search/diaries?q=${q}&pageSize=50`));
  check('⑦ 비인증 /search/diaries — 무회귀(B·C·D 전부 검색된다)',
    ids(anonSd.json?.items).includes(TB) && ids(anonSd.json?.items).includes(TC) && ids(anonSd.json?.items).includes(TD));
  const anonDet = await get(`/api/v1/public/trips/${TB}`);
  check('⑦ 비인증 /public/trips/:id — 무회귀(차단과 무관하게 200)', anonDet.status === 200, `status=${anonDet.status}`);
  await sleep(300);

  // ⑧ 만료·위조 토큰 — 401 이 아니라 **익명 취급**이어야 한다(공개 라우트가 토큰 때문에 더 나빠지면 안 됨)
  const badToken = await (async () => {
    const r = await fetch(BASE + '/api/v1/public/trips?pageSize=50', { headers: { Authorization: 'Bearer not-a-real-token' } });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  })();
  check('⑧ 위조 토큰 /public/trips — 401 이 아니라 200(익명 취급)', badToken.status === 200, `status=${badToken.status}`);
  check('⑧ 위조 토큰 /public/trips — 익명 결과와 동일(B 도 보인다)', ids(badToken.json?.items).includes(TB));
  await sleep(300);

  // ⑨ 기존 차단 소비처 무회귀 — 헬퍼로 수렴한 feed 가 종전과 같이 동작하는지(B 제외 / C 유지)
  const feed = list200('⑨ /feed/public', await get('/api/v1/feed/public?pageSize=50', true));
  check('⑨ /feed/public — 무회귀(차단 B 제외)', !ids(feed.json?.items).includes(TB), `ids=${ids(feed.json?.items)}`);
  check('⑨ /feed/public — 무회귀(대조군 C 유지)', ids(feed.json?.items).includes(TC));

  await app.close();
  await cleanup();
  await prisma.user.deleteMany({ where: { id: { in: USERS.map(([id]) => id) } } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
