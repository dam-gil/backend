/**
 * 꾸미기 캔버스 미디어가 정리 크론에 지워지지 않는지 검증 — 2026-09-20.
 *
 * 증상(운영 실측): 다이어리 꾸미기에 올린 사진은 `tripItem` 에도 표지에도 안 붙는다. 정리 크론의
 * 삭제 직전 재확인이 `tripItemId`·`coverMediaId` **둘만** 보고 있어서, 캔버스에만 놓인 사진이
 * `orphanedAt` + 7일 뒤 DB 행과 S3 파일째로 삭제되고 **깨진 이미지만 남았다**.
 * 살아있는 다이어리 1건(4장)이 실제로 삭제 예정이었고, 응급 un-orphan 으로 막은 뒤 이 수정을 만들었다.
 *
 * ⚠️ 이 스크립트가 지키는 3가지:
 *   ① **과보호 회귀** — "전부 skip" 으로 고치면 진짜 고아가 영원히 쌓인다. 참조 없는 미디어는
 *      여전히 삭제돼야 한다(#5). 이 대조군이 없으면 `return` 한 줄로도 통과한다.
 *   ② **전건 스캔** — `media.tripId` 로 캔버스를 역추적하는 최적화는 틀린다(운영 실측: 캔버스 참조
 *      55개 중 34개가 `media.tripId = null`). tripId 없는 캔버스 미디어도 보호돼야 한다(#9).
 *   ③ **권한 우회** — autosave 의 `mediaId` 는 클라이언트 문자열이다. 남의 미디어 id 를 실어
 *      보내 타인 미디어의 정리 상태를 바꿀 수 없어야 한다(#2).
 *
 * 전제: dev DB(`node scripts/dev-db.mjs`) + dev S3(`node scripts/dev-s3.mjs`) 가 떠 있어야 한다
 * (실제 크론 스크립트를 자식 프로세스로 그대로 돌려서 S3 삭제까지 확인한다).
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('media-orphan-canvas:verify');
import { execFileSync } from 'node:child_process';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';
import { S3Service } from '../src/integrations/s3/s3.service';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3224, BASE = `http://127.0.0.1:${PORT}`;
const RAW_DB_URL = process.env.DATABASE_URL!; // 자식 프로세스(크론)에 그대로 물려준다
process.env.DATABASE_URL = `${RAW_DB_URL}&pgbouncer=true`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const OWNER = 92400n;
const OTHER = 92401n;
const EXPIRED = new Date(Date.now() - 10 * 86_400_000); // ORPHAN_GRACE_DAYS=7 을 넘긴 시점

async function cleanup() {
  const tripIds = (await prisma.trip.findMany({ where: { userId: { in: [OWNER, OTHER] } }, select: { id: true } })).map((t) => t.id);
  if (tripIds.length) {
    await prisma.diaryEditorState.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripDailyCourse.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripRegion.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.trip.updateMany({ where: { id: { in: tripIds } }, data: { coverMediaId: null, renderedCoverMediaId: null } });
    await prisma.media.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripItem.deleteMany({ where: { tripId: { in: tripIds } } });
  }
  await prisma.media.deleteMany({ where: { ownerId: { in: [OWNER, OTHER] } } });
  await prisma.trip.deleteMany({ where: { userId: { in: [OWNER, OTHER] } } });
}

/**
 * orphanedAt 이 유예 만료 상태인 미디어를 만든다(정리 후보가 되도록).
 *
 * ⚠️ storageKey 는 **생성 후 실제 id 로 다시 쓴다**. 정리 스크립트는 S3 를
 * `media/{ownerId}/{mediaId}/` 프리픽스로 지우므로(운영 업로드 규약과 동일), 키에 다른 라벨을
 * 쓰면 DB 행만 지워지고 파일은 남는다 — 그러면 #10 이 제품 버그처럼 보이는 위조 실패를 만든다.
 */
async function mkMedia(label: string, extra: Record<string, unknown> = {}, owner = OWNER) {
  const created = await prisma.media.create({
    data: {
      ownerId: owner, mime: 'image/jpeg', status: 'ready',
      storageKey: `media/${owner}/tmp-${label}/original.jpg`,
      sourceType: 'gallery_upload', orphanedAt: EXPIRED, ...extra,
    },
  });
  return prisma.media.update({
    where: { id: created.id },
    data: {
      storageKey: `media/${owner}/${created.id}/original.jpg`,
      thumbKey: `media/${owner}/${created.id}/thumb.jpg`,
    },
  });
}

const imageObjects = (mediaIds: (string | number | bigint)[]) => ({
  objects: mediaIds.map((id, i) => ({
    objectId: `o${i}`, objectType: 'IMAGE', x: 0, y: 0, width: 10, height: 10,
    rotation: 0, layer: i, mediaId: String(id),
  })),
});

async function main() {
  for (const [id, nick] of [[OWNER, '캔버스검증소유자'], [OTHER, '캔버스검증타인']] as const) {
    await prisma.user.upsert({
      where: { id },
      create: { id, email: `moc-${id}@test.local`, nickname: nick },
      update: { deletedAt: null, status: 'active', nickname: nick, isTest: false },
    });
  }
  await cleanup();

  // ── 트립 2개: 살아있는 것 / 소프트삭제된 것 ──
  const live = await prisma.trip.create({
    data: { userId: OWNER, title: '살아있는 다이어리', status: 'editing', visibility: 'private', startDate: new Date('2026-09-07') },
  });
  const dead = await prisma.trip.create({
    data: { userId: OWNER, title: '삭제된 다이어리', status: 'completed', visibility: 'public', isDeleted: true, deletedAt: EXPIRED },
  });

  // ── 미디어 픽스처 ──
  const mCanvas = await mkMedia('canvas', { tripId: live.id });            // 살아있는 캔버스 참조 → skip
  const mCanvasNoTrip = await mkMedia('canvas-notrip');                    // tripId null + 캔버스 참조 → skip (#9)
  const mDeadCanvas = await mkMedia('dead-canvas', { tripId: dead.id });   // 삭제된 다이어리 캔버스 → 삭제 (#6)
  const mTrueOrphan = await mkMedia('true-orphan');                        // 어디에도 없음 → 삭제 (#5)
  const mRendered = await mkMedia('rendered');                             // renderedCoverMediaId → skip (#7)
  const mCover = await mkMedia('cover');                                   // coverMediaId → skip (#8)
  const mItem = await mkMedia('item');                                     // tripItemId → skip (#8)
  const mAutosave = await mkMedia('autosave');                             // B 검사용
  // 타인 소유 — 위조 mediaId 검사용. 유예가 남아 있어 크론 후보가 아니다(A 결과를 흐리지 않게).
  const mOther = await mkMedia('other', { orphanedAt: new Date() }, OTHER);

  const item = await prisma.tripItem.create({
    data: { tripId: live.id, kind: 'photo', capturedAt: new Date('2026-09-07T03:00:00Z'), order: 1 },
  });
  await prisma.media.update({ where: { id: mItem.id }, data: { tripItemId: item.id } });
  await prisma.trip.update({
    where: { id: live.id },
    data: { coverMediaId: mCover.id, renderedCoverMediaId: mRendered.id },
  });

  // 캔버스 — 살아있는 트립 1일차 / 삭제된 트립 1일차
  await prisma.diaryEditorState.create({
    data: { tripId: live.id, dayNumber: 1, editorState: imageObjects([mCanvas.id, mCanvasNoTrip.id]), revision: 1 },
  });
  await prisma.diaryEditorState.create({
    data: { tripId: dead.id, dayNumber: 1, editorState: imageObjects([mDeadCanvas.id]), revision: 1 },
  });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);
  const s3 = app.get(S3Service);

  // S3 실물 — 삭제가 정말 일어나는지/안 일어나는지 확인용(#10)
  for (const m of [mTrueOrphan, mCanvas]) {
    await s3.putObject(m.storageKey, Buffer.from('x'), 'image/jpeg');
  }
  const s3Has = async (key: string) => {
    try { await s3.headObject(key); return true; } catch { return false; }
  };
  check('사전조건: S3 에 실물 객체가 올라갔다', (await s3Has(mTrueOrphan.storageKey)) && (await s3Has(mCanvas.storageKey)));

  // ── B) autosave 가 캔버스 미디어를 un-orphan 하는가 ──────────────────
  const token = (sub: bigint) => 'Bearer ' + jwt.sign({ sub: String(sub) }, process.env.JWT_SECRET!, { expiresIn: '15m' });
  const autosave = async (dayNumber: number, mediaIds: (string | number | bigint)[], sub = OWNER) => {
    await sleep(450); // BURST_LIMIT=5회/2초
    const r = await fetch(`${BASE}/api/v1/trips/${live.id}/editor/autosave`, {
      method: 'POST',
      headers: { Authorization: token(sub), 'Content-Type': 'application/json' },
      body: JSON.stringify({ dayNumber, revision: 0, editorState: imageObjects(mediaIds) }),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const orphanedAt = async (id: bigint) =>
    (await prisma.media.findUniqueOrThrow({ where: { id }, select: { orphanedAt: true } })).orphanedAt;

  const r1 = await autosave(2, [mAutosave.id]);
  check('1. ★ autosave 로 캔버스에 놓은 사진은 orphanedAt 이 해제된다',
    r1.status === 200 && (await orphanedAt(mAutosave.id)) === null,
    `status=${r1.status} orphanedAt=${await orphanedAt(mAutosave.id)}`);

  const otherBefore = await orphanedAt(mOther.id);
  const r2 = await autosave(3, [mOther.id]);
  const otherAfter = await orphanedAt(mOther.id);
  check('2. ★ 남의 미디어 id 를 실어 보내도 그 미디어는 건드려지지 않는다(ownerId 필터)',
    r2.status === 200 && otherAfter !== null && otherBefore?.getTime() === otherAfter?.getTime(),
    `status=${r2.status} before=${otherBefore?.toISOString()} after=${otherAfter?.toISOString()}`);

  const r3 = await autosave(4, ['not-a-number']);
  check('3. mediaId 가 숫자가 아니면 400 없이 저장되고 조용히 무시된다(autosave 유실 방지)',
    r3.status === 200 && r3.json?.revision === 1, `status=${r3.status} revision=${r3.json?.revision}`);

  await app.close();

  // ── A) 정리 크론을 실제로 돌린다 ────────────────────────────────────
  // 픽스처의 orphanedAt 을 다시 만료 상태로 맞춘다(위 autosave 가 mAutosave 를 해제했으므로
  // 그건 그대로 두고, A 대상들만 확인). 크론은 실제 스크립트를 자식 프로세스로 실행한다.
  console.log('\n--- media:cleanup 실행 (실제 크론 스크립트) ---');
  const out = execFileSync('npx', ['ts-node', '--transpile-only', '--compiler-options', '{"module":"commonjs"}', 'scripts/media-cleanup.ts'], {
    encoding: 'utf8',
    env: { ...process.env, DATABASE_URL: RAW_DB_URL },
  });
  console.log(out.split('\n').filter((l) => l.includes('[media-cleanup]')).map((l) => `  ${l}`).join('\n'));
  console.log('---\n');

  const exists = async (id: bigint) => (await prisma.media.findUnique({ where: { id }, select: { id: true } })) !== null;

  check('4. ★ 살아있는 캔버스에 놓인 사진은 유예가 지나도 삭제되지 않는다', await exists(mCanvas.id));
  check('5. ★ 참조 없는 진짜 고아는 여전히 삭제된다(과보호 회귀 차단)', !(await exists(mTrueOrphan.id)));
  check('6. ★ 삭제된 다이어리의 캔버스 사진은 삭제된다(정상 정리 유지)', !(await exists(mDeadCanvas.id)));
  check('7. ★ renderedCoverMediaId 로만 참조되는 표지 스냅샷은 삭제되지 않는다', await exists(mRendered.id));
  check('8. coverMediaId 참조는 삭제되지 않는다(기존 가드 무회귀)', await exists(mCover.id));
  check('8. tripItemId 참조는 삭제되지 않는다(기존 가드 무회귀)', await exists(mItem.id));
  check('9. ★ media.tripId 가 null 인 캔버스 사진도 보호된다(전건 스캔이라야 통과)',
    await exists(mCanvasNoTrip.id));
  check('10. S3 파일도 판정대로 — 고아는 지워지고 캔버스 사진은 남는다',
    !(await s3Has(mTrueOrphan.storageKey)) && (await s3Has(mCanvas.storageKey)),
    `고아=${await s3Has(mTrueOrphan.storageKey)} 캔버스=${await s3Has(mCanvas.storageKey)}`);

  await cleanup();
  await prisma.user.deleteMany({ where: { id: { in: [OWNER, OTHER] } } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
