/**
 * AI-SRV-004 완료기준 검증 — "백엔드 서버가 최적화 엔진에 요청하고 결과를 받을 수 있다."
 * 실제 Nest HTTP 서버(main.ts 와 동일 부트스트랩)로 입력검증·algoVersion 기록을 확인하고,
 * course-router.ts 의 순수함수(twoOptOnce)는 직접 임포트해 실행시간 bound 를 실측한다(재구현 아님).
 * 사용법: npm run engine:verify (dev-db 가 떠 있어야 함)
 */
import 'dotenv/config';
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import * as jwt from 'jsonwebtoken';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { nnGreedyOrder, twoOptOnce, RoutePoint } from '../src/modules/recommend/course-router';
import { DEFAULT_ALGO_VERSION } from '../src/modules/recommend/course.config';

const PORT = 3198; // dev(3100)·rate-limit 검증(3199) 과 안 겹치는 전용 포트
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

/** course-router.ts 안 건드리고 랜덤 좌표로 합성 RoutePoint 생성(엔진 순수함수 직접 실행시간 실측용). */
function syntheticPoints(n: number): RoutePoint[] {
  const points: RoutePoint[] = [];
  for (let i = 0; i < n; i++) {
    points.push({ contentId: `p${i}`, lat: 35 + Math.random() * 2, lng: 128 + Math.random() * 2 });
  }
  return points;
}

async function main() {
  const token = tokenFor(1);

  // ── 1) 존재하지 않는 area → 엔진 진입 전 400, Course row 생성 안 됨 ──────────────
  const app1 = await bootstrapHttpApp();
  const beforeCount = await prisma.course.count({ where: { userId: 1n } });
  const badArea = await post('/api/v1/courses', token, { area: 99999, days: 1, transport: 'car' });
  const afterBadAreaCount = await prisma.course.count({ where: { userId: 1n } });
  check('존재하지 않는 area(99999) → 400', badArea.status === 400, `status=${badArea.status}`);
  check('400 응답이 표준 에러 포맷', badArea.json?.error?.code != null, `body=${JSON.stringify(badArea.json)}`);
  check('거부된 요청은 Course row 를 안 남김(엔진 진입 전 차단)', afterBadAreaCount === beforeCount, `before=${beforeCount}, after=${afterBadAreaCount}`);

  // ── 2) 정상 생성(무회귀) + algoVersion 기록·노출(기본값) ─────────────────────────
  const normal = await post('/api/v1/courses', token, { area: 35, days: 1, transport: 'car' });
  check('정상 코스 생성 무회귀(201, 5곳)', normal.status === 201 && normal.json?.items?.length === 5, `status=${normal.status}, items=${normal.json?.items?.length}`);
  check('응답에 algoVersion(기본값) 노출', normal.json?.algoVersion === DEFAULT_ALGO_VERSION, `algoVersion=${normal.json?.algoVersion}`);
  const savedCourse = await prisma.course.findUnique({ where: { id: BigInt(normal.json.id) } });
  check('DB Course row 에도 algoVersion 기록됨', savedCourse?.algoVersion === DEFAULT_ALGO_VERSION, `db.algoVersion=${savedCourse?.algoVersion}`);

  await app1.close();
  await new Promise((r) => setTimeout(r, 500)); // 포트 재사용 전 잠깐 대기

  // ── 3) ALGO_VERSION env 를 바꾸고 "재배포"(새 앱 컨텍스트)하면 반영되는지 ─────────
  process.env.ALGO_VERSION = 'v2-experiment';
  const app2 = await bootstrapHttpApp();
  const afterEnvChange = await post('/api/v1/courses', tokenFor(1), { area: 35, days: 1, transport: 'car' });
  check('ALGO_VERSION env 변경 후(새 앱 인스턴스) 응답에 반영됨', afterEnvChange.json?.algoVersion === 'v2-experiment', `algoVersion=${afterEnvChange.json?.algoVersion}`);
  const savedCourse2 = await prisma.course.findUnique({ where: { id: BigInt(afterEnvChange.json.id) } });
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
  await prisma.course.deleteMany({ where: { userId: 1n, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } } });

  console.log(`\n${pass}/${pass + fail} 통과`);
  await prisma.$disconnect();
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
