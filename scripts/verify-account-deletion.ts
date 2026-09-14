/**
 * MP 흡수 P4(MP-BE-022/024 — 탈퇴 정교화) 검증(2026-08-13) — 실 Nest HTTP 서버(main.ts와 동일
 * 부트스트랩)로 확인한다(재구현 아님). S3 장애를 실제로 재현하기 위해 앱 인스턴스를 3번 띄운다:
 *  A) 정상 S3 — 미리보기(실삭제 0)·확정(멱등)·tombstone 즉시 로그인차단(refresh 401)·커버리지
 *     회귀(S3 전버전 삭제 포함, 전 테이블 orphan 0).
 *  B) 깨진 S3 endpoint(127.0.0.1:1, 즉시 connection refused) — media target만 강제 실패 재현 →
 *     그래도 tombstone 유지(재활성 안 됨) + 다른 target은 전부 completed + job.status=failed.
 *  C) 다시 정상 S3로 복구 — retry 호출 시 media target도 completed로 전환, job.status=completed.
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run account-deletion:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('account-deletion:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import * as jwt from 'jsonwebtoken';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { S3Service } from '../src/integrations/s3/s3.service';

(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

const PORT = 3193; // settings(3194)·profile(3195)·trips(3196)·queue(3197)·engine(3198)·ratelimit(3199) 과 안 겹침
const BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}` });

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tokenFor(userId: number): string {
  return jwt.sign({ sub: String(userId) }, process.env.JWT_SECRET!, { expiresIn: '10m' });
}

function refreshTokenFor(userId: number, ver: number): string {
  return jwt.sign({ sub: String(userId), typ: 'refresh', ver }, process.env.JWT_SECRET!, { expiresIn: '10m' });
}

async function hit(path: string, opts: { token?: string; method?: string; body?: any } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-json */
  }
  return { status: res.status, json };
}

async function bootApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);
  return app;
}

/**
 * 검증용 데이터 시드 — 커버리지 회귀 확인을 위해 target마다 최소 1건씩. media는 실제 S3 오브젝트도
 * 올림(app의 S3Service 재사용, 006/TR-SRV-007과 동일 인프라) — uploadS3=false(B단계, S3 endpoint가
 * 의도적으로 깨져있음)면 그 부분만 건너뜀(seed 자체가 죽으면 안 되므로).
 */
async function seedFullCoverage(app: NestExpressApplication, userId: number, uploadS3 = true) {
  const trip = await prisma.trip.create({ data: { userId: BigInt(userId), title: '탈퇴 커버리지 검증', status: 'editing' } });
  const item = await prisma.tripItem.create({ data: { tripId: trip.id, kind: 'photo', capturedAt: new Date(), order: 1 } });
  // Media.tripItemId 가 연결 방향(TripItem 에는 mediaId 필드 없음, addItem()과 동일한 배선)
  const media = await prisma.media.create({ data: { ownerId: BigInt(userId), tripItemId: item.id, mime: 'image/jpeg', storageKey: `media/${userId}/${item.id}/original.jpg`, status: 'ready' } });
  await prisma.tripItemDecoration.create({ data: { tripItemId: item.id, textContent: '메모' } });
  await prisma.tripDailyCourse.create({ data: { tripId: trip.id, dayNumber: 1, visitOrder: 1 } });
  await prisma.diaryEditorState.create({ data: { tripId: trip.id, dayNumber: 1, editorState: { objects: [] } } });
  await prisma.savedPlace.create({ data: { userId: BigInt(userId), contentId: `verify-place-${userId}` } });
  const course = await prisma.course.create({ data: { userId: BigInt(userId), targetArea: 1, transport: 'car', days: 1, items: [] } });
  await prisma.courseEvent.create({ data: { userId: BigInt(userId), courseId: course.id, type: 'shown' } });
  await prisma.behaviorLog.create({ data: { userId: BigInt(userId), action: 'view' } });
  await prisma.feedback.create({ data: { userId: BigInt(userId), type: 'other', content: '탈퇴 검증용 피드백' } });
  await prisma.userProfile.upsert({ where: { userId: BigInt(userId) }, create: { userId: BigInt(userId), travelStyles: ['자연'] }, update: {} });
  await prisma.userAgreement.create({ data: { userId: BigInt(userId), docType: 'terms', version: 'v1', agreed: true } });

  const key1 = `media/${userId}/coverage-1.jpg`;
  const key2 = `media/${userId}/coverage-2.jpg`;
  if (uploadS3) {
    const s3 = app.get(S3Service);
    await s3.putObject(key1, Buffer.from('verify-1'), 'image/jpeg');
    await s3.putObject(key2, Buffer.from('verify-2'), 'image/jpeg');
    // 실제로 올라갔는지 사전 확인(삭제 전/후 대조 기준점)
    await s3.getObjectBuffer(key1);
    await s3.getObjectBuffer(key2);
  }

  return { tripId: trip.id, itemId: item.id, mediaId: media.id, s3Keys: [key1, key2] };
}

// deletePrefixAllVersions()는 ListObjectVersions를 쓰는데 s3rver(순수 JS 목)는 이 API를 구현 안 해서
// "method not allowed"로 실패한다(TR-SRV-007도 그래서 원래 로컬 minio로 검증했음) — docker-compose.yml
// 의 minio 서비스(9000, minioadmin/minioadmin, 이미 이 리포 로컬 dev 관례로 떠 있음)를 그대로 사용.
const VALID_S3_ENDPOINT = process.env.VERIFY_S3_ENDPOINT ?? 'http://127.0.0.1:9000';

async function main() {
  const HAPPY_USER = 90300;
  const FAIL_USER = 90301;
  process.env.S3_ENDPOINT = VALID_S3_ENDPOINT;
  process.env.S3_ACCESS_KEY = 'minioadmin';
  process.env.S3_SECRET_KEY = 'minioadmin';

  // 이전 실행이 중간에 죽었을 경우의 잔여 데이터 제거(재실행 안전) — deleteAccount()가 정상 커버하는
  // 테이블과 동일 목록으로 직접 정리(이 검증 자체가 그 로직을 테스트하는 대상이라 재사용 안 함).
  for (const id of [HAPPY_USER, FAIL_USER]) {
    const uid = BigInt(id);
    const trips = await prisma.trip.findMany({ where: { userId: uid }, select: { id: true } });
    const tripIds = trips.map((t) => t.id);
    const items = tripIds.length ? await prisma.tripItem.findMany({ where: { tripId: { in: tripIds } }, select: { id: true } }) : [];
    const itemIds = items.map((i) => i.id);
    if (itemIds.length) await prisma.tripItemDecoration.deleteMany({ where: { tripItemId: { in: itemIds } } });
    if (tripIds.length) {
      await prisma.tripDailyCourse.deleteMany({ where: { tripId: { in: tripIds } } });
      await prisma.diaryEditorState.deleteMany({ where: { tripId: { in: tripIds } } });
      await prisma.tripItem.deleteMany({ where: { tripId: { in: tripIds } } });
    }
    await prisma.media.deleteMany({ where: { ownerId: uid } });
    await prisma.trip.deleteMany({ where: { userId: uid } });
    await prisma.savedPlace.deleteMany({ where: { userId: uid } });
    await prisma.courseEvent.deleteMany({ where: { userId: uid } });
    await prisma.course.deleteMany({ where: { userId: uid } });
    await prisma.behaviorLog.deleteMany({ where: { userId: uid } });
    await prisma.feedback.deleteMany({ where: { userId: uid } });
    await prisma.userProfile.deleteMany({ where: { userId: uid } });
    await prisma.userAgreement.deleteMany({ where: { userId: uid } });
    await prisma.accountDeletionJob.deleteMany({ where: { userId: uid } });

    await prisma.user.upsert({
      where: { id: uid },
      create: { id: uid, email: `verify-deletion-${id}@test.local`, nickname: `탈퇴검증${id}`, isTest: true },
      update: { deletedAt: null, status: 'active', tokenVersion: 0, email: `verify-deletion-${id}@test.local`, nickname: `탈퇴검증${id}` },
    });
  }

  // ── A) 정상 S3 ──
  let app = await bootApp();
  try {
    const seed = await seedFullCoverage(app, HAPPY_USER);
    const token = tokenFor(HAPPY_USER);

    // MP-BE-022: 미리보기 — 실제 삭제 0
    const preview = await hit('/api/v1/account/deletion/preview', { token });
    check(
      'MP-BE-022 미리보기가 삭제대상 요약 반환',
      preview.status === 200 && preview.json?.deleted === false && preview.json?.willDelete?.trips === 1 && preview.json?.willDelete?.media === 1,
      `status=${preview.status} body=${JSON.stringify(preview.json)}`,
    );
    const tripStillThere = await prisma.trip.findUnique({ where: { id: seed.tripId } });
    check('미리보기 후에도 실제로는 아무것도 안 지워짐', tripStillThere !== null, `exists=${tripStillThere !== null}`);
    await sleep(450);

    // MP-BE-022/024: 확정
    const confirm1 = await hit('/api/v1/account', { method: 'DELETE', token });
    check(
      'MP-BE-024 확정 즉시 전 target completed + job.status=completed',
      confirm1.status === 200 && confirm1.json?.job?.status === 'completed',
      `status=${confirm1.status} body=${JSON.stringify(confirm1.json)}`,
    );
    const targets1 = confirm1.json?.job?.targets ?? {};
    check(
      '6개 target 전부 completed로 개별 기록됨',
      ['profile', 'diary', 'diary_editor', 'media', 'behavior_data', 'misc'].every((t) => targets1[t]?.status === 'completed'),
      `targets=${JSON.stringify(targets1)}`,
    );
    await sleep(450);

    // 멱등 — 재확정해도 같은 job, 중복 생성 안 됨
    const confirm2 = await hit('/api/v1/account', { method: 'DELETE', token });
    check('재확정은 멱등 — 동일 jobId 반환', confirm2.json?.job?.jobId === confirm1.json?.job?.jobId, `first=${confirm1.json?.job?.jobId} second=${confirm2.json?.job?.jobId}`);
    const jobCount = await prisma.accountDeletionJob.count({ where: { userId: BigInt(HAPPY_USER) } });
    check('재확정으로 job이 중복 생성되지 않음(DB엔 1건)', jobCount === 1, `count=${jobCount}`);
    await sleep(450);

    // tombstone 즉시 로그인 차단 — 확정 전에 발급된 refresh 토큰으로 재발급 시도 → 401
    const staleRefresh = refreshTokenFor(HAPPY_USER, 0);
    const refreshAttempt = await hit('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken: staleRefresh } });
    check('tombstone 후 기존 refresh 토큰으로 재발급 시도는 401(세션 무효화)', refreshAttempt.status === 401, `status=${refreshAttempt.status} body=${JSON.stringify(refreshAttempt.json)}`);
    await sleep(450);

    const userRow = await prisma.user.findUnique({ where: { id: BigInt(HAPPY_USER) } });
    check('DB엔 tombstone 상태로 남음(status=deleted, deletedAt 설정)', userRow?.status === 'deleted' && userRow?.deletedAt !== null, `status=${userRow?.status} deletedAt=${userRow?.deletedAt}`);

    // 커버리지 회귀 — 기존 실측 항목 전부 orphan 0 + S3 전버전 실제 삭제
    const [
      tripRows, itemRows, mediaRows, decoRows, dailyRows, editorRows,
      savedRows, courseRows, courseEventRows, behaviorRows, feedbackRows, profileRow, agreementRows,
    ] = await Promise.all([
      prisma.trip.findMany({ where: { userId: BigInt(HAPPY_USER) } }),
      prisma.tripItem.findMany({ where: { tripId: seed.tripId } }),
      prisma.media.findMany({ where: { ownerId: BigInt(HAPPY_USER) } }),
      prisma.tripItemDecoration.findMany({ where: { tripItemId: seed.itemId } }),
      prisma.tripDailyCourse.findMany({ where: { tripId: seed.tripId } }),
      prisma.diaryEditorState.findMany({ where: { tripId: seed.tripId } }),
      prisma.savedPlace.findMany({ where: { userId: BigInt(HAPPY_USER) } }),
      prisma.course.findMany({ where: { userId: BigInt(HAPPY_USER) } }),
      prisma.courseEvent.findMany({ where: { userId: BigInt(HAPPY_USER) } }),
      prisma.behaviorLog.findMany({ where: { userId: BigInt(HAPPY_USER) } }),
      prisma.feedback.findMany({ where: { userId: BigInt(HAPPY_USER) } }),
      prisma.userProfile.findUnique({ where: { userId: BigInt(HAPPY_USER) } }),
      prisma.userAgreement.findMany({ where: { userId: BigInt(HAPPY_USER) } }),
    ]);
    check(
      '커버리지 회귀 — 전 테이블 orphan 0(trip/item/media/decoration/daily/editorState/saved/course/courseEvent/behavior/feedback/profile/agreement)',
      tripRows.length === 0 &&
        itemRows.length === 0 &&
        mediaRows.length === 0 &&
        decoRows.length === 0 &&
        dailyRows.length === 0 &&
        editorRows.length === 0 &&
        savedRows.length === 0 &&
        courseRows.length === 0 &&
        courseEventRows.length === 0 &&
        behaviorRows.length === 0 &&
        feedbackRows.length === 0 &&
        profileRow === null &&
        agreementRows.length === 0,
      `trip=${tripRows.length} item=${itemRows.length} media=${mediaRows.length} deco=${decoRows.length} daily=${dailyRows.length} editor=${editorRows.length} saved=${savedRows.length} course=${courseRows.length} courseEvent=${courseEventRows.length} behavior=${behaviorRows.length} feedback=${feedbackRows.length} profile=${profileRow} agreement=${agreementRows.length}`,
    );

    const s3 = app.get(S3Service);
    let s3Key1Gone = false;
    let s3Key2Gone = false;
    try {
      await s3.getObjectBuffer(seed.s3Keys[0]);
    } catch {
      s3Key1Gone = true;
    }
    try {
      await s3.getObjectBuffer(seed.s3Keys[1]);
    } catch {
      s3Key2Gone = true;
    }
    check('MP-BE-024 커버리지 회귀 — S3 오브젝트 전부 실제로 삭제됨(전버전 purge)', s3Key1Gone && s3Key2Gone, `key1Gone=${s3Key1Gone} key2Gone=${s3Key2Gone}`);
  } finally {
    await app.close();
  }

  // ── B) 깨진 S3 endpoint — media target 강제 실패 ──
  const originalS3Endpoint = process.env.S3_ENDPOINT;
  process.env.S3_ENDPOINT = 'http://127.0.0.1:1'; // 즉시 connection refused
  app = await bootApp();
  try {
    const seed = await seedFullCoverage(app, FAIL_USER, false); // S3 endpoint가 의도적으로 깨져있어 실제 업로드는 건너뜀 — media target은 DB 미디어 행만으로도 실패 재현에 충분(ListObjectVersions 자체가 네트워크 단에서 실패)
    void seed;
    const token = tokenFor(FAIL_USER);

    const confirmFail = await hit('/api/v1/account', { method: 'DELETE', token });
    check(
      'MP-BE-024 media target 강제 실패 시 job.status=failed(다른 target은 completed)',
      confirmFail.status === 200 && confirmFail.json?.job?.status === 'failed' && confirmFail.json?.job?.targets?.media?.status === 'failed',
      `status=${confirmFail.status} body=${JSON.stringify(confirmFail.json)}`,
    );
    const targetsFail = confirmFail.json?.job?.targets ?? {};
    check(
      'media 제외 나머지 target은 전부 completed(부분실패가 다른 target을 막지 않음)',
      ['profile', 'diary', 'diary_editor', 'behavior_data', 'misc'].every((t) => targetsFail[t]?.status === 'completed'),
      `targets=${JSON.stringify(targetsFail)}`,
    );
    check('실패 원인(에러 메시지)이 기록됨', typeof targetsFail.media?.error === 'string' && targetsFail.media.error.length > 0, `error=${targetsFail.media?.error}`);
    await sleep(450);

    const userRowFail = await prisma.user.findUnique({ where: { id: BigInt(FAIL_USER) } });
    check(
      'MP-BE-024 일부 target 실패해도 계정은 재활성화되지 않음(tombstone 유지)',
      userRowFail?.status === 'deleted' && userRowFail?.deletedAt !== null,
      `status=${userRowFail?.status} deletedAt=${userRowFail?.deletedAt}`,
    );

    const mediaRowsFail = await prisma.media.findMany({ where: { ownerId: BigInt(FAIL_USER) } });
    check('media target 실패해도 DB 미디어 행은 이미 지워짐(S3만 재시도 대상으로 남음)', mediaRowsFail.length === 0, `count=${mediaRowsFail.length}`);
  } finally {
    await app.close();
  }

  // ── C) 정상 S3로 복구 — retry ──
  process.env.S3_ENDPOINT = originalS3Endpoint;
  app = await bootApp();
  try {
    const token = tokenFor(FAIL_USER);
    const retry = await hit('/api/v1/account/deletion/retry', { method: 'POST', token });
    check(
      'MP-BE-024 S3 복구 후 retry → media target도 completed, job.status=completed',
      retry.status === 200 && retry.json?.status === 'completed' && retry.json?.targets?.media?.status === 'completed',
      `status=${retry.status} body=${JSON.stringify(retry.json)}`,
    );
    check('retryCount 증가 기록됨', retry.json?.retryCount >= 1, `retryCount=${retry.json?.retryCount}`);
    check('완료 시각(completedAt) 기록됨', typeof retry.json?.completedAt === 'string', `completedAt=${retry.json?.completedAt}`);
  } finally {
    await app.close();
    await prisma.accountDeletionJob.deleteMany({ where: { userId: { in: [BigInt(HAPPY_USER), BigInt(FAIL_USER)] } } });
    await prisma.user.deleteMany({ where: { id: { in: [BigInt(HAPPY_USER), BigInt(FAIL_USER)] } } });
    await prisma.$disconnect();
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
