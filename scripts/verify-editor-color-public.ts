/**
 * Editor TEXT color 왕복 + 공개 본문 꾸미기 노출 검증 — 2026-09-18.
 *
 * 두 요청이 한 계약(EditorObjectDto TEXT)을 공유해서 함께 검증한다:
 *   요청1 color — DTO 에 없어서 ValidationPipe whitelist 가 **조용히 버리던** 회귀.
 *   요청2 editorDays — 게시한 공개 다이어리의 안쪽 꾸미기가 남에게 기본 배치로 보이던 문제.
 *   color 가 공개 editorDays 에도 실려야 타인에게 색이 보인다 → 셋(autosave→GET editor→public) 왕복을 다 본다.
 *
 * ⚠️ **최우선 검사는 프라이버시 대조군**이다: private·draft(미완성)·차단 상대의 다이어리가
 * editorDays 를 절대 안 내보내는지. 공개 다이어리만 보고 "잘 나온다"로 끝내면, 게이트가 통째로
 * 빠져도 통과한다(차단 커버리지 때 실제로 겪은 유형).
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('editor-color-public:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3219, BASE = `http://127.0.0.1:${PORT}`;
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const OWNER = 91900n, VIEWER = 91901n, BLOCKER = 91902n;
const USERS: [bigint, string][] = [[OWNER, '꾸미기작성자'], [VIEWER, '꾸미기뷰어'], [BLOCKER, '꾸미기차단자']];
const COLOR = '#FF6B6B';
const COLOR8 = '#11223344';

async function cleanup() {
  const ids = USERS.map(([id]) => id);
  const tripIds = (await prisma.trip.findMany({ where: { userId: { in: ids } }, select: { id: true } })).map((t) => t.id);
  if (tripIds.length) {
    await prisma.diaryEditorState.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.media.deleteMany({ where: { tripId: { in: tripIds } } });
  }
  await prisma.media.deleteMany({ where: { ownerId: { in: ids } } });
  await prisma.trip.deleteMany({ where: { userId: { in: ids } } });
  await prisma.block.deleteMany({ where: { OR: [{ blockerId: { in: ids } }, { blockedId: { in: ids } }] } });
}

async function main() {
  for (const [id, nickname] of USERS) {
    await prisma.user.upsert({
      where: { id },
      create: { id, email: `edc-${id}@test.local`, nickname },
      update: { deletedAt: null, status: 'active', nickname, isTest: false },
    });
  }
  await cleanup();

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

  /** 꾸미기 있는 트립 하나를 만든다(미완성 상태). media 는 작성자 소유 ready. */
  const makeTrip = async (title: string) => {
    const t = await prisma.trip.create({ data: { userId: OWNER, title, status: 'editing', visibility: 'private' } });
    const m = await prisma.media.create({
      data: { ownerId: OWNER, tripId: t.id, mime: 'image/jpeg', status: 'ready', storageKey: `media/${OWNER}/${t.id}/o/original.jpg`, thumbKey: `media/${OWNER}/${t.id}/o/thumb.jpg` },
    });
    return { trip: t, media: m };
  };
  const objectsFor = (mediaId: string) => [
    { objectId: 'txt1', objectType: 'TEXT', x: 10, y: 20, width: 100, height: 40, rotation: 0, layer: 1, text: '색깔 텍스트', fontFamily: 'Pretendard', fontSize: 18, align: 'center', color: COLOR },
    // ⚠️ fontFamily·align 은 기존 DTO 에서 TEXT **필수**다(@ValidateIf 만 있고 @IsOptional 이 없음).
    //    빠뜨리면 color 와 무관하게 요청 전체가 400 이 된다 — 픽스처에서 반드시 채울 것.
    { objectId: 'txt2', objectType: 'TEXT', x: 10, y: 80, width: 100, height: 40, rotation: 0, layer: 2, text: '알파 텍스트', fontFamily: 'Pretendard', fontSize: 14, align: 'left', color: COLOR8 },
    { objectId: 'txt3', objectType: 'TEXT', x: 10, y: 140, width: 100, height: 40, rotation: 0, layer: 3, text: '잘못된 색', fontFamily: 'Pretendard', fontSize: 14, align: 'left', color: 'not-a-color' },
    { objectId: 'img1', objectType: 'IMAGE', x: 0, y: 0, width: 200, height: 200, rotation: 0, layer: 0, mediaId, color: COLOR },
    { objectId: 'stk1', objectType: 'STICKER', x: 50, y: 50, width: 30, height: 30, rotation: 0, layer: 4, stickerId: 'heart', color: COLOR },
  ];

  // ── A. color 왕복 ─────────────────────────────────────────────
  const { trip: pub, media: pubMedia } = await makeTrip('꾸미기 공개다이어리');
  const save = await req('POST', `/api/v1/trips/${pub.id}/editor/autosave`, OWNER, {
    dayNumber: 1, revision: 0, editorState: { objects: objectsFor(pubMedia.id.toString()) },
  });
  check('Ⓐ autosave — 201/200', save.status === 201 || save.status === 200, `status=${save.status}`);

  const mine = await get(`/api/v1/trips/${pub.id}/editor`, OWNER);
  const objs = mine.json?.days?.[0]?.editorState?.objects ?? [];
  const byId = new Map(objs.map((o: any) => [o.objectId, o]));
  check('Ⓐ GET editor — TEXT color 가 왕복 저장된다(회귀 대상)', (byId.get('txt1') as any)?.color === COLOR,
    `color=${(byId.get('txt1') as any)?.color}`);
  check('Ⓐ 8자리 알파 색도 저장된다(#RRGGBBAA)', (byId.get('txt2') as any)?.color === COLOR8,
    `color=${(byId.get('txt2') as any)?.color}`);
  check('Ⓐ 잘못된 색은 400 이 아니라 그 필드만 버린다(autosave 저항성)',
    (byId.get('txt3') as any)?.color === undefined && (byId.get('txt3') as any)?.text === '잘못된 색',
    `color=${(byId.get('txt3') as any)?.color} text=${(byId.get('txt3') as any)?.text}`);
  check('Ⓐ 다른 TEXT 필드 무회귀(text/fontFamily/fontSize/align)',
    (byId.get('txt1') as any)?.fontFamily === 'Pretendard' && (byId.get('txt1') as any)?.align === 'center');
  check('Ⓐ 비-TEXT 에 color 가 와도 오류 없음(IMAGE/STICKER 저장됨, 렌더 미사용)',
    byId.has('img1') && byId.has('stk1'));

  // ── B. 게시 → 공개 노출 ───────────────────────────────────────
  await req('PATCH', `/api/v1/trips/${pub.id}/publish`, OWNER, { visibility: 'public' });
  const pubTrip = await prisma.trip.findUnique({ where: { id: pub.id }, select: { status: true, visibility: true } });
  check('Ⓑ 게시 — status=completed, visibility=public', pubTrip?.status === 'completed' && pubTrip?.visibility === 'public',
    `status=${pubTrip?.status} vis=${pubTrip?.visibility}`);

  // 비로그인
  const anon = await get(`/api/v1/public/trips/${pub.id}`);
  check('Ⓑ 비로그인 — 공개 상세 200', anon.status === 200, `status=${anon.status}`);
  const anonDays = anon.json?.editorDays ?? [];
  check('Ⓑ 비로그인 — editorDays 가 실린다', anonDays.length === 1 && anonDays[0].dayNumber === 1, `days=${anonDays.length}`);
  const anonObjs = new Map((anonDays[0]?.editorState?.objects ?? []).map((o: any) => [o.objectId, o]));
  check('Ⓑ 비로그인 — 공개 editorDays 에도 color 가 실린다(타인에게 색이 보임)',
    (anonObjs.get('txt1') as any)?.color === COLOR, `color=${(anonObjs.get('txt1') as any)?.color}`);
  check('Ⓑ objects shape 이 GET editor 와 동일(objectId/objectType/좌표 유지)',
    (anonObjs.get('txt1') as any)?.objectType === 'TEXT' && (anonObjs.get('txt1') as any)?.x === 10);
  check('Ⓑ revision·updatedAt 은 공개하지 않는다',
    anonDays[0].revision === undefined && anonDays[0].updatedAt === undefined,
    `keys=${Object.keys(anonDays[0]).join(',')}`);

  // 비소유자 로그인
  const other = await get(`/api/v1/public/trips/${pub.id}`, VIEWER);
  check('Ⓑ 비소유자 로그인 — editorDays 를 받는다', (other.json?.editorDays ?? []).length === 1);

  // ── C. 공개 미디어 presign ────────────────────────────────────
  const img = anonObjs.get('img1') as any;
  check('Ⓒ IMAGE 객체에 mediaUrl 이 실린다', typeof img?.mediaUrl === 'string' && img.mediaUrl.length > 0,
    `mediaUrl=${String(img?.mediaUrl).slice(0, 50)}`);
  if (typeof img?.mediaUrl === 'string') {
    const q = new URL(img.mediaUrl).searchParams;
    check('Ⓒ 공개 presign — TTL 3600(공개 상수)', q.get('X-Amz-Expires') === '3600', `exp=${q.get('X-Amz-Expires')}`);
    check('Ⓒ 공개 presign — Cache-Control public', (q.get('response-cache-control') ?? '').includes('public'),
      `cc=${q.get('response-cache-control')}`);
    check('Ⓒ detail(1080px) 파생본을 가리킨다', new URL(img.mediaUrl).pathname.endsWith('/detail.jpg'),
      `path=${new URL(img.mediaUrl).pathname}`);
  }

  // 남의 미디어를 참조하면 presign 되지 않는다(공개 경로 ownerId 재확인)
  const foreign = await prisma.media.create({
    data: { ownerId: VIEWER, mime: 'image/jpeg', status: 'ready', storageKey: `media/${VIEWER}/x/original.jpg` },
  });
  await prisma.diaryEditorState.updateMany({
    where: { tripId: pub.id, dayNumber: 1 },
    data: { editorState: { objects: [{ objectId: 'foreign', objectType: 'IMAGE', x: 0, y: 0, width: 10, height: 10, rotation: 0, layer: 0, mediaId: foreign.id.toString() }] } },
  });
  const afterForeign = await get(`/api/v1/public/trips/${pub.id}`);
  const fObj = (afterForeign.json?.editorDays?.[0]?.editorState?.objects ?? [])[0];
  check('Ⓒ ★ 남의 미디어는 공개 presign 되지 않는다(ownerId 재확인)', fObj?.mediaUrl === null,
    `mediaUrl=${fObj?.mediaUrl}`);

  // ── D. ★ 프라이버시 대조군 — 최우선 ───────────────────────────
  // D-1 private(미게시)
  const { trip: priv, media: privMedia } = await makeTrip('꾸미기 비공개다이어리');
  await req('POST', `/api/v1/trips/${priv.id}/editor/autosave`, OWNER, {
    dayNumber: 1, revision: 0, editorState: { objects: objectsFor(privMedia.id.toString()) },
  });
  const privRes = await get(`/api/v1/public/trips/${priv.id}`, VIEWER);
  check('Ⓓ ★ private 다이어리 — 공개 상세 자체가 404(editorDays 유출 없음)', privRes.status === 404, `status=${privRes.status}`);

  // D-2 draft(=public 로 바꿨지만 status 미완성)
  const { trip: draft, media: draftMedia } = await makeTrip('꾸미기 미완성다이어리');
  await req('POST', `/api/v1/trips/${draft.id}/editor/autosave`, OWNER, {
    dayNumber: 1, revision: 0, editorState: { objects: objectsFor(draftMedia.id.toString()) },
  });
  await prisma.trip.update({ where: { id: draft.id }, data: { visibility: 'public', publishedAt: new Date() } }); // status 는 editing 그대로
  const draftRes = await get(`/api/v1/public/trips/${draft.id}`, VIEWER);
  check('Ⓓ ★ 미완성(status=editing) 다이어리 — 404(editorDays 유출 없음)', draftRes.status === 404, `status=${draftRes.status}`);

  // D-3 차단 상대의 공개 다이어리
  await prisma.block.create({ data: { blockerId: BLOCKER, blockedId: OWNER } });
  const blockedRes = await get(`/api/v1/public/trips/${pub.id}`, BLOCKER);
  check('Ⓓ ★ 차단 관계 — 공개 다이어리도 404(editorDays 유출 없음)', blockedRes.status === 404, `status=${blockedRes.status}`);
  check('Ⓓ 대조군 — 차단 안 한 뷰어는 여전히 200', (await get(`/api/v1/public/trips/${pub.id}`, VIEWER)).status === 200);

  // D-4 게시 후 편집 잠금(⑦ 불변식)
  const lockedSave = await req('POST', `/api/v1/trips/${pub.id}/editor/autosave`, OWNER, {
    dayNumber: 2, revision: 0, editorState: { objects: [] },
  });
  check('Ⓓ 게시 후 autosave 차단 — 409 DIARY_COMPLETED(공개 중 편집 불가)',
    lockedSave.status === 409 && lockedSave.json?.error?.code === 'DIARY_COMPLETED',
    `status=${lockedSave.status} code=${lockedSave.json?.error?.code}`);

  // ── E. 꾸미기 없는 다이어리 → 빈 배열 ─────────────────────────
  const bare = await prisma.trip.create({
    data: { userId: OWNER, title: '꾸미기 없음', status: 'completed', visibility: 'public', publishedAt: new Date() },
  });
  const bareRes = await get(`/api/v1/public/trips/${bare.id}`);
  check('Ⓔ 꾸미기 없으면 editorDays: [] (null 아님)',
    Array.isArray(bareRes.json?.editorDays) && bareRes.json.editorDays.length === 0,
    `editorDays=${JSON.stringify(bareRes.json?.editorDays)}`);

  // ── F. GET editor 는 여전히 소유자 전용 ───────────────────────
  check('Ⓕ GET /trips/:id/editor — 비소유자는 404(소유자 전용 유지)',
    (await get(`/api/v1/trips/${pub.id}/editor`, VIEWER)).status === 404);
  check('Ⓕ GET /trips/:id/editor — 비로그인은 401', (await get(`/api/v1/trips/${pub.id}/editor`)).status === 401);

  await app.close();
  await cleanup();
  await prisma.media.deleteMany({ where: { ownerId: { in: USERS.map(([id]) => id) } } });
  await prisma.user.deleteMany({ where: { id: { in: USERS.map(([id]) => id) } } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
