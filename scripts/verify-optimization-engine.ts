/**
 * AI-SRV-004 완료기준 검증 — "백엔드 서버가 최적화 엔진에 요청하고 결과를 받을 수 있다."
 * 실제 Nest HTTP 서버(main.ts 와 동일 부트스트랩)로 입력검증·algoVersion 기록을 확인하고,
 * course-router.ts 의 순수함수(twoOptOnce)는 직접 임포트해 실행시간 bound 를 실측한다(재구현 아님).
 *
 * AI-SRV-005 — POST /courses 가 동기 응답에서 202+jobId(비동기 큐)로 바뀌어서, 이 스크립트도
 * 폴링으로 결과를 받도록 맞췄다(엔진 자체의 완료기준은 그대로, 전달 방식만 바뀜). 큐 검증 없이
 * 순수하게 Redis 만 뜨우려고 redis-memory-server 로 로컬 임시 인스턴스를 띄운다(devDependency).
 * 사용법: npm run engine:verify (dev-db 가 떠 있어야 함)
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('engine:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import * as jwt from 'jsonwebtoken';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { nnGreedyOrder, twoOptOnce, RoutePoint } from '../src/modules/recommend/course-router';
import { DEFAULT_ALGO_VERSION } from '../src/modules/recommend/course.config';
import { ensureRedisUrl } from './lib/optional-redis';

const PORT = 3198; // dev(3100)·rate-limit 검증(3199)·async-queue 검증(3197) 과 안 겹치는 전용 포트
const BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}` });

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

function tokenFor(userId: number): string {
  return jwt.sign({ sub: String(userId) }, process.env.JWT_SECRET!, { expiresIn: '10m' });
}

async function bootstrapHttpApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);
  return app;
}

async function post(path: string, token: string, body: any) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function getJson(path: string, token: string) {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

/** jobId 상태가 completed/failed 로 끝날 때까지 폴링 — AI-SRV-005 큐 결과를 기다리는 공용 헬퍼. */
async function waitForJob(token: string, jobId: string, timeoutMs = 20000): Promise<{ status: number; json: any }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await getJson(`/api/v1/courses/jobs/${jobId}`, token);
    if (r.json?.state === 'completed' || r.json?.state === 'failed') return r;
    await new Promise((res) => setTimeout(res, 300));
  }
  throw new Error(`job ${jobId} 타임아웃(${timeoutMs}ms) — state=pending`);
}

/** course-router.ts 안 건드리고 랜덤 좌표로 합성 RoutePoint 생성(엔진 순수함수 직접 실행시간 실측용). */
function syntheticPoints(n: number): RoutePoint[] {
  const points: RoutePoint[] = [];
  for (let i = 0; i < n; i++) {
    points.push({ contentId: `p${i}`, lat: 35 + Math.random() * 2, lng: 128 + Math.random() * 2 });
  }
  return points;
}

async function main() {
  const stopRedis = await ensureRedisUrl();

  const token = tokenFor(1);

  // ── 1) 존재하지 않는 area → 큐 진입 전 400, Course row 생성 안 됨 ───────────────
  const app1 = await bootstrapHttpApp();
  const beforeCount = await prisma.course.count({ where: { userId: 1n } });
  const badArea = await post('/api/v1/courses', token, { area: 99999, days: 1, transport: 'car' });
  const afterBadAreaCount = await prisma.course.count({ where: { userId: 1n } });
  check('존재하지 않는 area(99999) → 400', badArea.status === 400, `status=${badArea.status}`);
  check('400 응답이 표준 에러 포맷', badArea.json?.error?.code != null, `body=${JSON.stringify(badArea.json)}`);
  check('거부된 요청은 Course row 를 안 남김(큐 진입 전 차단)', afterBadAreaCount === beforeCount, `before=${beforeCount}, after=${afterBadAreaCount}`);

  // ── 2) 정상 생성(무회귀) + algoVersion 기록·노출(기본값) — 202 로 받은 jobId 를 폴링 ──
  const enqueued = await post('/api/v1/courses', token, { area: 35, days: 1, transport: 'car' });
  check('정상 요청 202 + jobId 즉시 반환(AI-SRV-005)', enqueued.status === 202 && !!enqueued.json?.jobId, `status=${enqueued.status}, body=${JSON.stringify(enqueued.json)}`);
  const done = await waitForJob(token, enqueued.json.jobId);
  const normal = done.json.result;
  check('정상 코스 생성 무회귀(완료, 5곳)', done.json.state === 'completed' && normal?.items?.length === 5, `state=${done.json.state}, items=${normal?.items?.length}`);
  check('결과에 algoVersion(기본값) 노출', normal?.algoVersion === DEFAULT_ALGO_VERSION, `algoVersion=${normal?.algoVersion}`);
  const savedCourse = await prisma.course.findUnique({ where: { id: BigInt(normal.id) } });
  check('DB Course row 에도 algoVersion 기록됨', savedCourse?.algoVersion === DEFAULT_ALGO_VERSION, `db.algoVersion=${savedCourse?.algoVersion}`);

  await app1.close();
  await new Promise((r) => setTimeout(r, 500)); // 포트 재사용 전 잠깐 대기

  // ── 3) ALGO_VERSION env 를 바꾸고 "재배포"(새 앱 컨텍스트)하면 반영되는지 ─────────
  process.env.ALGO_VERSION = 'v2-experiment';
  const app2 = await bootstrapHttpApp();
  const enqueued2 = await post('/api/v1/courses', tokenFor(2), { area: 35, days: 1, transport: 'car' });
  const done2 = await waitForJob(tokenFor(2), enqueued2.json.jobId);
  check('ALGO_VERSION env 변경 후(새 앱 인스턴스) 결과에 반영됨', done2.json.result?.algoVersion === 'v2-experiment', `algoVersion=${done2.json.result?.algoVersion}`);
  const savedCourse2 = await prisma.course.findUnique({ where: { id: BigInt(done2.json.result.id) } });
  check('DB 에도 바뀐 버전으로 기록됨', savedCourse2?.algoVersion === 'v2-experiment', `db.algoVersion=${savedCourse2?.algoVersion}`);
  await app2.close();
  delete process.env.ALGO_VERSION;

  // ── 4) 실행시간 bound 실측 — 엔진(2-opt) 순수함수를 입력 상한 최대치(n=25)로 직접 실행 ──
  const maxPoints = syntheticPoints(25); // days(≤5)*PLACES_PER_DAY(5) 상한과 동일 규모
  const t0 = Date.now();
  const order = twoOptOnce(nnGreedyOrder(maxPoints, 0), maxPoints);
  const elapsedMs = Date.now() - t0;
  check('입력 상한 최대치(n=25)에서 2-opt 실행시간이 안전망(500ms) 이내', elapsedMs < 500, `elapsed=${elapsedMs}ms`);
  check('결과가 유효한 순열(길이·전 인덱스 보존)', order.length === maxPoints.length && new Set(order).size === maxPoints.length);

  // ── 5) 안전망 자체 동작 — budgetMs=0 으로 강제해도 안 걸리고 유효한 best-so-far 반환 ──
  const t1 = Date.now();
  const forcedOrder = twoOptOnce(nnGreedyOrder(maxPoints, 0), maxPoints, 0);
  const forcedElapsedMs = Date.now() - t1;
  check('budgetMs=0 강제해도 즉시 반환(무한대기 없음)', forcedElapsedMs < 100, `elapsed=${forcedElapsedMs}ms`);
  check('budgetMs=0 이어도 유효한 순열 반환(best-so-far)', forcedOrder.length === maxPoints.length && new Set(forcedOrder).size === maxPoints.length);

  // 테스트로 만든 코스 정리
  await prisma.course.deleteMany({ where: { userId: { in: [1n, 2n] }, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } } });

  console.log(`\n${pass}/${pass + fail} 통과`);
  await prisma.$disconnect();
  await stopRedis();
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
