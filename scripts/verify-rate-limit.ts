/**
 * AI-SRV-013 완료기준 검증 — "과도한 요청으로 인한 서버 부하와 외부 API 비용 증가가 방지된다."
 * 실제 Nest HTTP 서버를 테스트 포트로 띄우고(main.ts 와 동일한 trust proxy/글로벌 pr리픽스 설정) 진짜
 * HTTP 요청으로 검증한다 — 재구현 아님. 사용법: npm run ratelimit:verify (dev-db 가 떠 있어야 함)
 */
import 'dotenv/config';
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import * as jwt from 'jsonwebtoken';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { RedisMemoryServer } from 'redis-memory-server';
import { AppModule } from '../src/app.module';
import {
  BURST_LIMIT,
  EXPENSIVE_BURST_LIMIT,
  EXPENSIVE_BURST_TTL_MS,
} from '../src/common/throttling/throttle.config';

const PORT = 3199; // 실제 dev 서버(3100)와 안 겹치는 전용 테스트 포트
const BASE = `http://127.0.0.1:${PORT}`;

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

async function hit(path: string, opts: { token?: string; xff?: string; method?: string; body?: any } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.xff) headers['X-Forwarded-For'] = opts.xff;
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
    /* non-json (e.g. plain text) */
  }
  return { status: res.status, headers: res.headers, json };
}

async function main() {
  // AI-SRV-005: POST /courses 가 이제 BullMQ 큐를 거쳐야 해서 Redis 가 필요함 — 로컬 검증용 임시 인스턴스.
  const redisServer = new RedisMemoryServer();
  process.env.REDIS_URL = `redis://${await redisServer.getHost()}:${await redisServer.getPort()}`;

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.set('trust proxy', 1); // main.ts 와 동일 — 검증도 실제 부트스트랩 설정을 그대로 재현
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const userA = tokenFor(1);
  const userB = tokenFor(2);

  // ── 1) 일반 엔드포인트 버스트 초과 → 429 + Retry-After + RATE_LIMITED ──────────────
  const results: Awaited<ReturnType<typeof hit>>[] = [];
  for (let i = 0; i < BURST_LIMIT + 2; i++) {
    results.push(await hit('/api/v1/places/search?q=경주', { token: userA }));
  }
  const blocked = results.find((r) => r.status === 429);
  check('일반 요청 버스트 초과 시 429 발생', !!blocked, `${results.map((r) => r.status).join(',')}`);
  check('429 응답에 표준 에러 포맷(RATE_LIMITED) 사용', blocked?.json?.error?.code === 'RATE_LIMITED', `code=${blocked?.json?.error?.code}`);
  check('429 응답 detail 에 retryAfterSec 포함', typeof blocked?.json?.error?.detail?.retryAfterSec === 'number', `detail=${JSON.stringify(blocked?.json?.error?.detail)}`);
  check('429 응답에 Retry-After 헤더(표준, 접미사 없음) 존재', !!blocked?.headers.get('retry-after'), `Retry-After=${blocked?.headers.get('retry-after')}`);

  // 다음 라운드 테스트가 이전 버스트의 잔여 카운트에 안 걸리게, burst 윈도우(2s)가 지나가길 기다림.
  await new Promise((r) => setTimeout(r, 2200));

  // ── 2) 코스 생성 "정상 사용" 빈도 → 안 막힘 (① 확인) ──────────────────────────────
  // AI-SRV-005: POST /courses 가 동기 201(코스 본문)에서 비동기 202(jobId, 큐 enqueue)로 바뀜.
  // 같은 body 를 반복해도 큐 dedup(진행중 중복 차단)은 jobId 만 재사용할 뿐 응답은 그대로 202 라
  // 이 테스트(요청 자체가 막히는지)엔 영향 없음.
  const normalUsageResults: number[] = [];
  for (let i = 0; i < EXPENSIVE_BURST_LIMIT; i++) {
    const r = await hit('/api/v1/courses', { token: userA, method: 'POST', body: { area: 35, days: 1, transport: 'car' } });
    normalUsageResults.push(r.status);
    await new Promise((res) => setTimeout(res, 700)); // 한 번 계획하며 다시 생성해보는 정도의 클릭 간격
  }
  check(
    `코스 생성 정상 빈도(${EXPENSIVE_BURST_LIMIT}회, 700ms 간격) 전부 통과(무회귀, 202 enqueue)`,
    normalUsageResults.every((s) => s === 202),
    `statuses=${normalUsageResults.join(',')}`,
  );

  await new Promise((r) => setTimeout(r, EXPENSIVE_BURST_TTL_MS + 300));

  // ── 3) 코스 생성 진짜 버스트(빠르게 연타) → 별도(더 엄격한) 한도에서 차단 (③ 확인) ──────
  const burstCourseResults: number[] = [];
  for (let i = 0; i < EXPENSIVE_BURST_LIMIT + 2; i++) {
    const r = await hit('/api/v1/courses', { token: userA, method: 'POST', body: { area: 35, days: 1, transport: 'car' } });
    burstCourseResults.push(r.status);
  }
  check(
    '코스 생성 빠른 연타는 비용 유발 전용 한도에서 차단됨',
    burstCourseResults.includes(429),
    `statuses=${burstCourseResults.join(',')}`,
  );

  await new Promise((r) => setTimeout(r, 2200));

  // ── 4) 로그인/재발급 — burst 완화로 안 막힘 (② 확인) ──────────────────────────────
  const loginResults: number[] = [];
  for (let i = 0; i < BURST_LIMIT + 3; i++) {
    // 자격증명은 일부러 틀림 — 429 로 안 막히는지만 확인(401 은 정상 동작, 429 만 실패로 침)
    const r = await hit('/api/v1/auth/login', { method: 'POST', body: { email: 'nouser@example.com', password: 'wrong' } });
    loginResults.push(r.status);
  }
  check('로그인 반복(일반 burst 한도 초과분 포함)이 429 로 안 막힘', !loginResults.includes(429), `statuses=${loginResults.join(',')}`);

  // ── 5) 헬스체크 — 완전 예외 ────────────────────────────────────────────────────
  const healthResults: number[] = [];
  for (let i = 0; i < BURST_LIMIT + 5; i++) {
    const r = await hit('/health');
    healthResults.push(r.status);
  }
  check('헬스체크는 rate limit 완전 예외(전부 200)', healthResults.every((s) => s === 200), `statuses=${healthResults.join(',')}`);

  await new Promise((r) => setTimeout(r, 2200));

  // ── 6) X-Forwarded-For 반영 — 서로 다른 클라이언트 IP 는 독립 버킷 (프록시 뒤 IP 구분) ──
  const ipA = '203.0.113.10';
  const ipB = '203.0.113.20';
  const ipAResults: number[] = [];
  for (let i = 0; i < BURST_LIMIT + 1; i++) {
    ipAResults.push((await hit('/api/v1/places/search?q=서울', { xff: ipA })).status);
  }
  const ipBFirst = await hit('/api/v1/places/search?q=서울', { xff: ipB });
  check('IP A 는 버스트 한도 초과로 429', ipAResults.includes(429), `ipA=${ipAResults.join(',')}`);
  check('IP A 가 막힌 직후에도 IP B(X-Forwarded-For 로 구분)는 통과 — 프록시 뒤 실제 클라이언트 IP 분리 확인', ipBFirst.status !== 429, `ipB첫요청=${ipBFirst.status}`);

  await new Promise((r) => setTimeout(r, 2200));

  // ── 7) userId 기준 분리 — 같은 IP 라도 다른 인증 사용자는 독립 버킷 ────────────────
  const userAResults: number[] = [];
  for (let i = 0; i < BURST_LIMIT + 1; i++) {
    userAResults.push((await hit('/api/v1/places/search?q=부산', { token: userA })).status);
  }
  const userBFirst = await hit('/api/v1/places/search?q=부산', { token: userB });
  check('userA 는 버스트 한도 초과로 429', userAResults.includes(429), `userA=${userAResults.join(',')}`);
  check('userA 가 막힌 직후에도 userB(다른 인증 사용자)는 통과 — userId 기준 분리 확인', userBFirst.status !== 429, `userB첫요청=${userBFirst.status}`);

  console.log(`\n${pass}/${pass + fail} 통과`);
  await app.close();
  await redisServer.stop();
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
