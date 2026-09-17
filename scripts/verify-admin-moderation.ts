/**
 * 운영자 조치(④) 검증 — 2026-09-17 (애플 재심사 대응).
 *
 * 핵심은 **숨긴 다이어리가 공개 노출 경로에서 하나도 빠짐없이 사라지는가** 다.
 * ②'(차단 커버리지)에서 소비처 4곳이 통째로 누락됐던 것과 같은 구조라, STEP 0 에서 전수한
 * 11개 노출 경로를 여기서 전부 때린다 — 특히 PUBLIC_DIARY_FILTER 를 **못 쓰는 우회 2곳**:
 *   · GET /likes/trips   ($queryRaw 라 SQL 에 손으로 AND t."hiddenAt" IS NULL)
 *   · GET /media/{id}    (판정 컬럼만 select 하는 경로라 select + 검사식 양쪽)
 *
 * ⚠️ 대조군이 필수다(verify-block-coverage 의 교훈): 숨긴 게 사라지는 것만 보면 "필터가 과해서
 * 전부 사라지는" 버그를 통과시킨다. 매 경로에서 **숨긴 H 는 사라지고 대조군 K 는 남는지** 를 함께 본다.
 * 실제로 block 검증 초안이 pageSize 상한 초과로 전부 400 을 받아 빈 목록을 "성공"으로 읽을 뻔했다
 * — 그래서 list200() 가드도 그대로 가져온다.
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('admin-moderation:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3215, BASE = `http://127.0.0.1:${PORT}`;
// ⚠️ 앱(PrismaService)도 같은 커넥션 옵션을 쓰게 process.env 자체를 바꾼다 — 스크립트 클라이언트에만
// 붙이면 write 가 많을 때 앱 쪽에서 `prepared statement "sNN" does not exist` 가 터진다(로컬 PGlite).
// verify-account-deletion.ts / verify-async-queue.ts 가 쓰는 것과 같은 관행.
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

// A=운영자(ADMIN_USER_IDS), V=일반 뷰어, W=작성자(H·K 둘 다 씀)
const ADMIN = 91500n, V = 91501n, W = 91502n;
const USERS: [bigint, string][] = [[ADMIN, '조치검증운영자'], [V, '조치검증뷰어'], [W, '조치검증작성자']];
const TITLE = '조치검증';
const PLACE = 'admin-moderation-place';
process.env.ADMIN_USER_IDS = String(ADMIN); // AdminGuard 가 ConfigService 로 읽음 — 부트스트랩 전에 세팅

async function cleanup() {
  const ids = USERS.map(([id]) => id);
  const tripIds = (await prisma.trip.findMany({ where: { userId: { in: ids } }, select: { id: true } })).map((t) => t.id);
  if (tripIds.length) {
    await prisma.media.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripItem.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.comment.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.like.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.savedDiary.deleteMany({ where: { tripId: { in: tripIds } } });
  }
  await prisma.media.deleteMany({ where: { ownerId: { in: ids } } });
  await prisma.trip.deleteMany({ where: { userId: { in: ids } } });
  await prisma.report.deleteMany({ where: { reporterId: { in: ids } } });
}

async function main() {
  for (const [id, nickname] of USERS) {
    await prisma.user.upsert({
      where: { id },
      create: { id, email: `admmod-${id}@test.local`, nickname, passwordHash: null },
      update: { deletedAt: null, status: 'active', nickname, isTest: false },
    });
  }
  await cleanup();
  await prisma.placeCache.upsert({
    where: { contentId: PLACE },
    create: { contentId: PLACE, source: 'tour', contentTypeId: '12', title: '조치검증장소', addr1: '서울', lat: 37.5, lng: 127.0, placeType: 'attraction', regionId: 100 },
    update: {},
  });

  // H=숨길 다이어리, K=대조군(안 숨김). 조건을 완전히 동일하게 두고 hiddenAt 만 다르게 한다.
  const mk = (label: string) =>
    prisma.trip.create({ data: { userId: W, title: `${TITLE} ${label}`, status: 'completed', visibility: 'public', publishedAt: new Date(), areaCode: 1 } });
  const tripH = await mk('숨김대상'), tripK = await mk('대조군');

  // 지도 관련 다이어리 경로용 tripItem + 미디어 경로용 Media(ready)
  const mediaIdByTrip = new Map<string, string>();
  for (const t of [tripH, tripK]) {
    const item = await prisma.tripItem.create({ data: { tripId: t.id, kind: 'photo', capturedAt: new Date(), order: 1, placeContentId: PLACE } });
    const m = await prisma.media.create({
      data: { ownerId: W, tripId: t.id, tripItemId: item.id, mime: 'image/jpeg', status: 'ready', storageKey: `media/${W}/${t.id}/original.jpg`, thumbKey: `media/${W}/${t.id}/thumb.jpg` },
    });
    mediaIdByTrip.set(t.id.toString(), m.id.toString());
    // V 가 둘 다 좋아요·저장해 둔다 — 숨김 후 목록에서 빠지는지 보려면 먼저 들어 있어야 한다.
    await prisma.like.create({ data: { userId: V, tripId: t.id } });
    await prisma.savedDiary.create({ data: { userId: V, tripId: t.id } });
  }
  // 댓글 — H 에 2개(하나는 숨길 것), commentCount 정합 확인용
  const cHide = await prisma.comment.create({ data: { tripId: tripH.id, userId: V, body: '숨길 댓글' } });
  await prisma.comment.create({ data: { tripId: tripH.id, userId: V, body: '남을 댓글' } });
  await prisma.trip.update({ where: { id: tripH.id }, data: { commentCount: 2 } });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const tok = (id: bigint) => 'Bearer ' + jwt.sign({ sub: String(id) }, process.env.JWT_SECRET!, { expiresIn: '15m' });
  const req = async (method: string, u: string, who?: bigint, body?: unknown) => {
    const r = await fetch(BASE + u, {
      method,
      headers: { ...(who ? { Authorization: tok(who) } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const get = (u: string, who?: bigint) => req('GET', u, who);
  const ids = (arr: any[]) => (arr ?? []).map((x) => String(x.id ?? x.tripId));
  /** 200 이 아니면 즉시 실패 — 400 의 빈 items 를 "숨김 성공"으로 오독하지 않기 위한 가드. */
  const list200 = (name: string, r: { status: number; json: any }) => {
    if (r.status !== 200) check(`${name} — 응답이 200 이어야 함`, false, `status=${r.status}`);
    return r;
  };
  const H = tripH.id.toString(), K = tripK.id.toString();
  const q = encodeURIComponent(TITLE);
  const mediaH = mediaIdByTrip.get(H)!, mediaK = mediaIdByTrip.get(K)!;

  // ── 0. 숨기기 전 — 11개 경로에 H·K 둘 다 보이는 게 출발점(여기가 깨지면 이후 검증이 무의미) ──
  const pre = list200('사전확인 /public/trips', await get('/api/v1/public/trips?pageSize=50', V));
  check('⓪ 사전확인 — 숨기기 전엔 H·K 둘 다 공개목록에 보인다',
    ids(pre.json?.items).includes(H) && ids(pre.json?.items).includes(K), `ids=${ids(pre.json?.items)}`);
  await sleep(300);

  // ── 1. 운영자 숨김 ──
  const hide = await req('PATCH', `/api/v1/admin/trips/${H}/hide`, ADMIN, { reason: '검증' });
  check('① PATCH /admin/trips/:id/hide — 200 + hidden=true', hide.status === 200 && hide.json?.hidden === true, `status=${hide.status}`);
  const hideByUser = await req('PATCH', `/api/v1/admin/trips/${K}/hide`, V, {});
  check('① 비운영자는 403 (AdminGuard)', hideByUser.status === 403, `status=${hideByUser.status}`);
  await sleep(300);

  // ── 2. 공개 노출 경로 전수 — H 사라짐 AND K 유지 ──
  const paths: [string, string, bigint | undefined][] = [
    ['②-1 /public/trips (비인증)', '/api/v1/public/trips?pageSize=50', undefined],
    ['②-2 /public/trips (로그인)', '/api/v1/public/trips?pageSize=50', V],
    ['②-3 /feed/public', '/api/v1/feed/public?pageSize=50', V],
    ['②-4 /search/diaries (비인증)', `/api/v1/search/diaries?q=${q}&pageSize=50`, undefined],
    ['②-5 /search/diaries (로그인)', `/api/v1/search/diaries?q=${q}&pageSize=50`, V],
    ['②-6 /map/places/:id/diaries', `/api/v1/map/places/${PLACE}/diaries?pageSize=50`, V],
    ['②-7 /likes/trips ($queryRaw 우회)', '/api/v1/likes/trips?pageSize=50', V],
    ['②-8 /saves/trips', '/api/v1/saves/trips?pageSize=50', V],
  ];
  for (const [name, path, who] of paths) {
    const r = list200(name, await get(path, who));
    const got = ids(r.json?.items);
    check(`${name} — 숨긴 H 가 사라진다`, !got.includes(H), `ids=${got}`);
    check(`${name} — 대조군 K 는 남는다`, got.includes(K));
    await sleep(200);
  }

  // ②-9 상세 — 숨긴 건 404, 대조군은 200
  check('②-9 /public/trips/:id — 숨긴 H 는 404', (await get(`/api/v1/public/trips/${H}`, V)).status === 404);
  check('②-9 /public/trips/:id — 대조군 K 는 200', (await get(`/api/v1/public/trips/${K}`, V)).status === 200);
  check('②-9 /public/trips/:id (비인증) — 숨긴 H 는 404', (await get(`/api/v1/public/trips/${H}`)).status === 404);
  await sleep(200);

  // ②-10 미디어 — resolveTripForMedia 우회 경로
  const mH = await get(`/api/v1/media/${mediaH}`, V);
  check('②-10 /media/:id — 숨긴 다이어리의 미디어는 403(비소유자)', mH.status === 403, `status=${mH.status}`);
  const mK = await get(`/api/v1/media/${mediaK}`, V);
  check('②-10 /media/:id — 대조군 미디어는 200', mK.status === 200, `status=${mK.status}`);
  check('②-10 /media/:id — 소유자 본인은 숨겨져도 200(본인 콘텐츠는 유지)',
    (await get(`/api/v1/media/${mediaH}`, W)).status === 200);
  await sleep(200);

  // ②-11 상호작용 게이트(visibleTrip 수렴) — 좋아요·댓글이 숨긴 다이어리에서 막힌다
  check('②-11 POST /trips/:id/likes — 숨긴 H 는 404', (await req('POST', `/api/v1/trips/${H}/likes`, V)).status === 404);
  check('②-11 GET /trips/:id/comments — 숨긴 H 는 404', (await get(`/api/v1/trips/${H}/comments`, V)).status === 404);
  check('②-11 GET /trips/:id/comments — 대조군 K 는 200', (await get(`/api/v1/trips/${K}/comments`, V)).status === 200);
  await sleep(200);

  // ── 3. 작성자 본인에게는 남는다 + hiddenAt 동봉 ──
  const mine = list200('③ /feed/me', await get('/api/v1/feed/me?pageSize=50', W));
  const mineItems = mine.json?.items ?? [];
  check('③ /feed/me — 작성자 본인에겐 숨긴 H 가 그대로 보인다', ids(mineItems).includes(H), `ids=${ids(mineItems)}`);
  check('③ /feed/me — hiddenAt 이 실려온다(배지용)', mineItems.find((x: any) => String(x.id) === H)?.hiddenAt != null);
  check('③ /feed/me — 대조군 K 의 hiddenAt 은 null', mineItems.find((x: any) => String(x.id) === K)?.hiddenAt == null);
  await sleep(200);

  // ── 4. 재게시로 숨김을 못 푼다 ──
  await prisma.trip.update({ where: { id: tripH.id }, data: { status: 'editing' } }); // publish 전이 가능 상태로
  const rep = await req('PATCH', `/api/v1/trips/${H}/publish`, W, { visibility: 'public' });
  check('④ publish — 숨긴 다이어리 재게시는 409 CONTENT_HIDDEN',
    rep.status === 409 && rep.json?.error?.code === 'CONTENT_HIDDEN', `status=${rep.status} code=${rep.json?.error?.code}`);
  await prisma.trip.update({ where: { id: tripH.id }, data: { status: 'completed' } });
  await sleep(200);

  // ── 5. unhide 대칭 — 되돌리면 전부 복귀 ──
  const unhide = await req('PATCH', `/api/v1/admin/trips/${H}/unhide`, ADMIN);
  check('⑤ unhide — 200 + hidden=false', unhide.status === 200 && unhide.json?.hidden === false);
  const back = list200('⑤ 복귀확인', await get('/api/v1/public/trips?pageSize=50', V));
  check('⑤ unhide — 공개목록에 H 가 돌아온다', ids(back.json?.items).includes(H), `ids=${ids(back.json?.items)}`);
  check('⑤ unhide — 미디어도 다시 200', (await get(`/api/v1/media/${mediaH}`, V)).status === 200);
  await sleep(200);

  // ── 6. 댓글 숨김 + commentCount 정합 ──
  const before = await prisma.trip.findUnique({ where: { id: tripH.id }, select: { commentCount: true } });
  const ch = await req('PATCH', `/api/v1/admin/comments/${cHide.id}/hide`, ADMIN, { reason: '검증' });
  check('⑥ 댓글 숨김 — 200', ch.status === 200 && ch.json?.hidden === true, `status=${ch.status}`);
  const afterHide = await prisma.trip.findUnique({ where: { id: tripH.id }, select: { commentCount: true } });
  check('⑥ 댓글 숨김 — commentCount 가 1 내려간다', afterHide!.commentCount === before!.commentCount - 1,
    `${before!.commentCount} -> ${afterHide!.commentCount}`);
  const cl = list200('⑥ 댓글목록', await get(`/api/v1/trips/${H}/comments?pageSize=50`, V));
  const bodies = (cl.json?.items ?? []).map((c: any) => c.body);
  check('⑥ 댓글목록 — 숨긴 댓글이 빠진다', !bodies.includes('숨길 댓글'), `bodies=${bodies}`);
  check('⑥ 댓글목록 — 대조군 댓글은 남는다(목록 길이 = commentCount)',
    bodies.includes('남을 댓글') && bodies.length === afterHide!.commentCount, `len=${bodies.length} count=${afterHide!.commentCount}`);
  await sleep(200);
  await req('PATCH', `/api/v1/admin/comments/${cHide.id}/unhide`, ADMIN);
  const afterUnhide = await prisma.trip.findUnique({ where: { id: tripH.id }, select: { commentCount: true } });
  check('⑥ 댓글 숨김해제 — commentCount 가 되돌아온다', afterUnhide!.commentCount === before!.commentCount,
    `${afterHide!.commentCount} -> ${afterUnhide!.commentCount}`);
  await sleep(200);

  // ── 7. 신고함 조회 ──
  const rpt = await req('POST', '/api/v1/reports', V, { targetType: 'trip', targetId: Number(H), reason: 'abuse', detail: '검증 신고' });
  check('⑦ 신고 접수 — 201', rpt.status === 201, `status=${rpt.status}`);
  const box = list200('⑦ 신고함', await get('/api/v1/reports?status=open&pageSize=50', ADMIN));
  const mineRpt = (box.json?.items ?? []).find((r: any) => String(r.target?.id) === H);
  check('⑦ GET /reports?status=open — 접수한 신고가 보인다', !!mineRpt, `total=${box.json?.total}`);
  check('⑦ 신고함 — 대상 발췌·작성자가 조인돼 온다',
    mineRpt?.target?.exists === true && mineRpt?.target?.preview?.includes(TITLE) && mineRpt?.target?.authorId === String(W),
    `target=${JSON.stringify(mineRpt?.target)}`);
  check('⑦ 신고함 — 신고자 닉네임이 온다', mineRpt?.reporter?.id === String(V));
  check('⑦ 신고함 — total 이 온다(미처리 N건 표시용)', typeof box.json?.total === 'number');
  check('⑦ 신고함 — 비운영자는 403', (await get('/api/v1/reports?status=open', V)).status === 403);
  await sleep(200);

  // reportId 를 준 숨김은 그 신고만 resolved 로 닫는다
  const rid = mineRpt.id;
  await req('PATCH', `/api/v1/admin/trips/${H}/hide`, ADMIN, { reason: '검증', reportId: Number(rid) });
  const closed = await prisma.report.findUnique({ where: { id: BigInt(rid) } });
  check('⑦ reportId 를 준 숨김 — 그 신고가 resolved 로 닫힌다', closed?.status === 'resolved', `status=${closed?.status}`);
  await req('PATCH', `/api/v1/admin/trips/${H}/unhide`, ADMIN);
  await sleep(200);

  // ── 8. 사용자 정지 — 로그인 2경로 차단 + 토큰 무효화 ──
  const PW = 'Verify!2026pw';
  const bcrypt = await import('bcryptjs');
  await prisma.user.update({ where: { id: V }, data: { passwordHash: await bcrypt.hash(PW, 10), email: `admmod-${V}@test.local` } });
  const loginOk = await req('POST', '/api/v1/auth/login', undefined, { email: `admmod-${V}@test.local`, password: PW });
  check('⑧ 정지 전 — 로그인 성공(대조군)', loginOk.status === 200 || loginOk.status === 201, `status=${loginOk.status}`);
  // ⚠️ 응답 필드는 `refresh` 다(`refreshToken` 아님 — 요청 바디 쪽 이름과 다르다).
  // 이름을 틀리면 undefined 가 되어 아래 검사가 조용히 건너뛰어진다 — 정지의 핵심인 토큰 무효화가
  // 검증 안 된 채 초록불이 되므로, 값이 없으면 건너뛰지 말고 실패시킨다.
  const refreshTok = loginOk.json?.refresh;
  check('⑧ 정지 전 — refresh 토큰을 받아둔다(무효화 검증 전제)', typeof refreshTok === 'string' && refreshTok.length > 0);

  const susp = await req('PATCH', `/api/v1/admin/users/${V}/suspend`, ADMIN, { reason: '검증' });
  check('⑧ PATCH /admin/users/:id/suspend — 200', susp.status === 200 && susp.json?.suspended === true, `status=${susp.status}`);
  const loginBlocked = await req('POST', '/api/v1/auth/login', undefined, { email: `admmod-${V}@test.local`, password: PW });
  check('⑧ 정지 후 — 이메일 로그인이 401 ACCOUNT_SUSPENDED',
    loginBlocked.status === 401 && loginBlocked.json?.error?.code === 'ACCOUNT_SUSPENDED',
    `status=${loginBlocked.status} code=${loginBlocked.json?.error?.code}`);
  const rf = await req('POST', '/api/v1/auth/refresh', undefined, { refreshToken: refreshTok });
  check('⑧ 정지 후 — 기존 refresh 토큰으로 재발급 불가(tokenVersion++ / revoke)', rf.status === 401, `status=${rf.status}`);
  const unsusp = await req('PATCH', `/api/v1/admin/users/${V}/unsuspend`, ADMIN);
  check('⑧ unsuspend — 200 + status=active', unsusp.status === 200 && unsusp.json?.status === 'active');
  const loginBack = await req('POST', '/api/v1/auth/login', undefined, { email: `admmod-${V}@test.local`, password: PW });
  check('⑧ 정지해제 후 — 로그인 복귀', loginBack.status === 200 || loginBack.status === 201, `status=${loginBack.status}`);

  await app.close();
  await cleanup();
  await prisma.user.deleteMany({ where: { id: { in: USERS.map(([id]) => id) } } });
  await prisma.placeCache.deleteMany({ where: { contentId: PLACE } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
