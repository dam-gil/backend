/**
 * 다이어리 저장(북마크) 검증 — #4 신설 기능.
 *
 * 핵심 관심사 3가지:
 *  ① 멱등성 — 중복 저장이 행을 늘리지 않고 saveCount 도 한 번만 오른다(집계 컬럼이 어긋나면 랭킹이 틀어진다).
 *  ② 저장 대상 정책 — 공개·완성 다이어리만. 비공개/미완성은 존재를 숨기며 404.
 *  ③ **저장 후 회귀** — 저장해 둔 다이어리가 비공개로 바뀌면 목록에서 빠져야 한다.
 *     저장 레코드는 남기므로 다시 공개되면 돌아온다. 이게 #3(status 누출)과 같은 원칙이다.
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('saved-diary:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3213, BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL + '&pgbouncer=true' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const OWNER = 91300n, VIEWER = 91301n;
const PLACE = 'saved-diary-place';

async function cleanup() {
  const tripIds = (await prisma.trip.findMany({ where: { userId: { in: [OWNER, VIEWER] } }, select: { id: true } })).map((t) => t.id);
  if (tripIds.length) {
    await prisma.savedDiary.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripItem.deleteMany({ where: { tripId: { in: tripIds } } });
  }
  await prisma.savedDiary.deleteMany({ where: { userId: { in: [OWNER, VIEWER] } } });
  await prisma.trip.deleteMany({ where: { userId: { in: [OWNER, VIEWER] } } });
  await prisma.behaviorLog.deleteMany({ where: { userId: { in: [OWNER, VIEWER] } } });
}

async function main() {
  for (const [id, em, nick] of [[OWNER, 'sd-owner', '저장작성자'], [VIEWER, 'sd-viewer', '저장뷰어']] as const) {
    await prisma.user.upsert({
      where: { id: id as bigint },
      create: { id: id as bigint, email: `${em}@test.local`, nickname: nick },
      update: { deletedAt: null, status: 'active', nickname: nick },
    });
  }
  await cleanup();
  await prisma.placeCache.upsert({
    where: { contentId: PLACE },
    create: { contentId: PLACE, source: 'tour', contentTypeId: '12', title: '저장검증장소', addr1: '서울', lat: 37.5, lng: 127.0, placeType: 'attraction', regionId: 100 },
    update: {},
  });

  const mk = async (title: string, status: 'completed' | 'recording', visibility: 'public' | 'private') =>
    prisma.trip.create({ data: { userId: OWNER, title, status, visibility, publishedAt: new Date(), areaCode: 1 } });

  const pub = await mk('SD 공개완성', 'completed', 'public');
  const draft = await mk('SD 미완성', 'recording', 'public');
  const priv = await mk('SD 비공개', 'completed', 'private');
  const willHide = await mk('SD 나중에비공개', 'completed', 'public');
  // 랭킹 비교용: 좋아요는 더 많지만 저장이 없는 다이어리
  const rival = await mk('SD 라이벌(좋아요만)', 'completed', 'public');
  await prisma.trip.update({ where: { id: rival.id }, data: { likeCount: 5 } });
  for (const t of [pub, rival]) {
    await prisma.tripItem.create({ data: { tripId: t.id, kind: 'photo', capturedAt: new Date(), order: 1, placeContentId: PLACE } });
  }

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);
  const H = { Authorization: 'Bearer ' + jwt.sign({ sub: String(VIEWER) }, process.env.JWT_SECRET!, { expiresIn: '15m' }), 'Content-Type': 'application/json' };
  const call = async (m: string, u: string) => {
    const r = await fetch(BASE + u, { method: m, headers: H });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const saveCountOf = async (id: bigint) => (await prisma.trip.findUnique({ where: { id }, select: { saveCount: true } }))!.saveCount;

  // ── ① 저장 + 멱등 ────────────────────────────────────────────────
  const s1 = await call('POST', `/api/v1/trips/${pub.id}/saves`);
  check('① 공개·완성 다이어리 저장 성공', s1.status === 201 && s1.json?.saved === true, `status=${s1.status}`);
  await sleep(500);
  const s2 = await call('POST', `/api/v1/trips/${pub.id}/saves`);
  check('① 중복 저장도 성공(멱등)', s2.status === 201 && s2.json?.saved === true, `status=${s2.status}`);
  const rows = await prisma.savedDiary.count({ where: { userId: VIEWER, tripId: pub.id } });
  check('① 중복 저장해도 행은 1개', rows === 1, `rows=${rows}`);
  check('① saveCount 도 1 (집계 컬럼이 두 번 안 오름)', (await saveCountOf(pub.id)) === 1, `saveCount=${await saveCountOf(pub.id)}`);
  await sleep(500);

  // ── ② 저장 대상 정책 ──────────────────────────────────────────────
  const d = await call('POST', `/api/v1/trips/${draft.id}/saves`);
  check('② 미완성(status=recording) 저장 거부 — 404', d.status === 404, `status=${d.status} code=${d.json?.error?.code}`);
  await sleep(500);
  const p = await call('POST', `/api/v1/trips/${priv.id}/saves`);
  check('② 비공개 저장 거부 — 404(존재 노출 안 함)', p.status === 404, `status=${p.status}`);
  await sleep(500);
  check('② 거부된 건 저장 행이 안 생김', (await prisma.savedDiary.count({ where: { userId: VIEWER, tripId: { in: [draft.id, priv.id] } } })) === 0);

  // ── ③ 목록 ──────────────────────────────────────────────────────
  await call('POST', `/api/v1/trips/${willHide.id}/saves`);
  await sleep(500);
  const list1 = await call('GET', '/api/v1/saves/trips?pageSize=50');
  const ids1 = (list1.json?.items ?? []).map((x: any) => x.tripId);
  check('③ 목록 표준형 { items, page, pageSize, hasNext }',
    ['items', 'page', 'pageSize', 'hasNext'].every((k) => k in (list1.json ?? {})), `keys=${Object.keys(list1.json ?? {}).join(',')}`);
  check('③ 저장한 2건이 목록에 나옴', ids1.includes(pub.id.toString()) && ids1.includes(willHide.id.toString()), `ids=${ids1}`);
  check('③ 항목에 savedAt·saveCount 포함', typeof list1.json?.items?.[0]?.savedAt === 'string' && typeof list1.json?.items?.[0]?.saveCount === 'number');
  await sleep(500);

  // ── ④ 저장 후 회귀(비공개 전환) — 이 검증이 핵심 ──────────────────
  await prisma.trip.update({ where: { id: willHide.id }, data: { visibility: 'private' } });
  const list2 = await call('GET', '/api/v1/saves/trips?pageSize=50');
  const ids2 = (list2.json?.items ?? []).map((x: any) => x.tripId);
  check('④ 저장 후 비공개로 바뀐 다이어리는 목록에서 빠짐', !ids2.includes(willHide.id.toString()), `ids=${ids2}`);
  check('④ 저장 레코드 자체는 남아 있음(다시 공개되면 복귀)',
    (await prisma.savedDiary.count({ where: { userId: VIEWER, tripId: willHide.id } })) === 1);
  await prisma.trip.update({ where: { id: willHide.id }, data: { visibility: 'public' } });
  await sleep(500);
  const list3 = await call('GET', '/api/v1/saves/trips?pageSize=50');
  check('④ 다시 공개되면 목록에 복귀', (list3.json?.items ?? []).map((x: any) => x.tripId).includes(willHide.id.toString()));
  await sleep(500);

  // ── ⑤ 해제 멱등 ──────────────────────────────────────────────────
  const u1 = await call('DELETE', `/api/v1/trips/${willHide.id}/saves`);
  check('⑤ 저장 해제 성공', u1.status === 200 && u1.json?.deleted === true, `status=${u1.status}`);
  await sleep(500);
  const u2 = await call('DELETE', `/api/v1/trips/${willHide.id}/saves`);
  check('⑤ 이미 해제된 것도 200(멱등)', u2.status === 200, `status=${u2.status}`);
  check('⑤ 해제해도 saveCount 가 음수로 안 감', (await saveCountOf(willHide.id)) === 0, `saveCount=${await saveCountOf(willHide.id)}`);
  await sleep(500);

  // ── ⑥ 랭킹 — save 신호가 실제로 반영되나 ──────────────────────────
  const rel = await call('GET', `/api/v1/map/places/${PLACE}/diaries?pageSize=50`);
  check('⑥ signals.save = available', rel.json?.signals?.save === 'available', `signals=${JSON.stringify(rel.json?.signals)}`);
  const order = (rel.json?.items ?? []).map((x: any) => x.tripId);
  // pub: save 1건(가중치 5) / rival: like 5건(가중치 3) — log1p 감쇠 후 rival 이 앞선다.
  // 여기서 보는 건 "저장이 점수에 실제로 들어갔는가"다: 저장 전이라면 pub 점수가 0 이어야 한다.
  const pubItem = (rel.json?.items ?? []).find((x: any) => x.tripId === pub.id.toString());
  check('⑥ 저장된 다이어리의 relevanceScore > 0 (save 가 점수에 반영됨)', (pubItem?.relevanceScore ?? 0) > 0, `score=${pubItem?.relevanceScore} order=${order}`);
  check('⑥ 응답에 saveCount·isSaved 노출', pubItem?.saveCount === 1 && pubItem?.isSaved === true, `saveCount=${pubItem?.saveCount} isSaved=${pubItem?.isSaved}`);
  await sleep(500);

  // ── ⑦ 행동로그 ───────────────────────────────────────────────────
  const acts = await prisma.behaviorLog.findMany({ where: { userId: VIEWER, action: { in: ['DIARY_SAVE', 'DIARY_UNSAVE'] } }, select: { action: true } });
  check('⑦ DIARY_SAVE / DIARY_UNSAVE 적재됨',
    acts.some((a) => a.action === 'DIARY_SAVE') && acts.some((a) => a.action === 'DIARY_UNSAVE'),
    `actions=${[...new Set(acts.map((a) => a.action))].join(',')}`);

  // ── ⑧ §2-1 계정 purge ────────────────────────────────────────────
  await call('POST', `/api/v1/trips/${pub.id}/saves`);
  await sleep(500);
  const before = await prisma.savedDiary.count({ where: { userId: VIEWER } });
  const del = await fetch(`${BASE}/api/v1/account`, { method: 'DELETE', headers: H });
  check('⑧ 탈퇴 요청 성공', del.status === 200, `status=${del.status}`);
  await sleep(1200);
  const after = await prisma.savedDiary.count({ where: { userId: VIEWER } });
  check('⑧ 탈퇴 시 내 저장 기록이 purge 됨(§2-1)', before > 0 && after === 0, `before=${before} after=${after}`);

  await app.close();
  await cleanup();
  await prisma.accountDeletionJob.deleteMany({ where: { userId: { in: [OWNER, VIEWER] } } });
  await prisma.user.deleteMany({ where: { id: { in: [OWNER, VIEWER] } } });
  await prisma.placeCache.deleteMany({ where: { contentId: PLACE } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
