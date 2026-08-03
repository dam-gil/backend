/**
 * AI-SRV-005 완료기준 검증 — "최적화 작업 중에도 일반 API 요청이 차단되지 않는다."
 * + (A) Redis 배포 완료기준 — "/health 가 redis:up + status 정상".
 *
 * 실제 Nest HTTP 서버(main.ts 와 동일 부트스트랩)로 진짜 요청을 보내 검증한다(재구현 아님).
 * Redis 는 redis-memory-server 로 로컬 임시 인스턴스를 띄운다(devDependency, 실제 redis-server
 * 바이너리를 받아 실행 — ioredis-mock 류와 달리 BullMQ 가 쓰는 Lua 스크립트까지 정상 동작).
 * 실패·재시도 시나리오는 CoursesService.generate() 를 일시적으로 monkeypatch 해서 실패를
 * 정확히 통제한다(verify-resilience.ts 가 global.fetch 를 가로채는 것과 같은 접근 — 큐/프로세서/
 * 재시도 로직 자체는 전부 실제 코드로 실행됨).
 * 사용법: npm run queue:verify (dev-db 가 떠 있어야 함)
 */
import 'dotenv/config';
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import * as jwt from 'jsonwebtoken';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { RedisMemoryServer } from 'redis-memory-server';
import { AppModule } from '../src/app.module';
import { CoursesService } from '../src/modules/courses/courses.service';

const PORT = 3197; // engine(3198)·ratelimit(3199) 과 안 겹치는 전용 포트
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

async function getJson(path: string, token?: string) {
  const t0 = Date.now();
  const res = await fetch(`${BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, elapsedMs: Date.now() - t0 };
}

async function postCourse(token: string, body: any) {
  const res = await fetch(`${BASE}/api/v1/courses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

async function waitForJob(token: string, jobId: string, timeoutMs = 25000): Promise<{ status: number; json: any; states: string[] }> {
  const deadline = Date.now() + timeoutMs;
  const states: string[] = [];
  while (Date.now() < deadline) {
    const r = await getJson(`/api/v1/courses/jobs/${jobId}`, token);
    if (!states.length || states[states.length - 1] !== r.json?.state) states.push(r.json?.state);
    if (r.json?.state === 'completed' || r.json?.state === 'failed') return { ...r, states };
    await new Promise((res) => setTimeout(res, 150));
  }
  throw new Error(`job ${jobId} 타임아웃(${timeoutMs}ms) — states 관찰=${states.join('→')}`);
}

async function main() {
  const redisServer = new RedisMemoryServer();
  process.env.REDIS_URL = `redis://${await redisServer.getHost()}:${await redisServer.getPort()}`;

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const coursesService = app.get(CoursesService);
  const originalGenerate = coursesService.generate.bind(coursesService);

  // ── (A) Redis 배포 — /health 가 redis:up + status 정상으로 바뀌는지 ──────────────────
  const health = await getJson('/health');
  check('/health redis:up', health.json?.checks?.redis === 'up', `checks=${JSON.stringify(health.json?.checks)}`);
  check('/health status 정상(더 이상 degraded 아님)', health.json?.status === 'ok', `status=${health.json?.status}`);

  // ── (B)② 상태 관리 — 대기/실행중/완료 전이 + 결과가 기존 동기 파이프라인과 구조적으로 동일 ──
  const userQueued = 10;
  const enqueued = await postCourse(tokenFor(userQueued), { area: 35, days: 1, transport: 'car' });
  check('POST /courses → 202 + jobId(비동기)', enqueued.status === 202 && !!enqueued.json?.jobId, `status=${enqueued.status}`);
  const jobResult = await waitForJob(tokenFor(userQueued), enqueued.json.jobId);
  check('작업 상태가 완료로 전이됨(폴링으로 관찰)', jobResult.json.state === 'completed', `states=${jobResult.states.join('→')}`);

  // 같은 파이프라인을 큐 없이 직접 호출(별도 사용자) — 두 결과의 "형태"가 같은지 비교해서
  // 큐가 기존 로직을 감싸기만 했을 뿐 결과를 바꾸지 않았음을 확인(실제 장소 선정은 실시간 TourAPI라
  // 완전히 같은 값은 아닐 수 있어 구조/불변식으로 비교).
  const directResultRaw = await originalGenerate(11n, { area: 35, days: 1, transport: 'car' } as any);
  // BullMQ 는 job 결과를 Redis 에 JSON 으로 저장해서 notice:undefined 같은 키는 사라짐(JSON.stringify
  // 표준 동작) — HTTP 응답으로 나갈 때도 어차피 같은 직렬화를 거치므로, 공정한 비교를 위해 직접호출
  // 결과도 같은 JSON 왕복을 시켜서 비교(원본 in-memory 객체 vs 이미 직렬화된 값 비교는 불공평함).
  const directResult = JSON.parse(JSON.stringify(directResultRaw));
  const queuedResult = jobResult.json.result;
  check(
    '큐 결과 구조가 동기 직접호출 결과와 동일(필드셋, JSON 직렬화 기준)',
    Object.keys(queuedResult).sort().join(',') === Object.keys(directResult).sort().join(','),
    `queued=${Object.keys(queuedResult).sort()}, direct=${Object.keys(directResult).sort()}`,
  );
  check('큐 결과 items 개수 동일 로직(5곳)', queuedResult.items.length === 5 && directResult.items.length === 5, `queued=${queuedResult.items.length}, direct=${directResult.items.length}`);
  check('큐 결과에도 algoVersion 기록됨', typeof queuedResult.algoVersion === 'string' && queuedResult.algoVersion.length > 0, `algoVersion=${queuedResult.algoVersion}`);

  // ── (B)③ 재시도 — 일시 장애(retryable) 는 attempts+backoff 로 재시도 후 성공 ──────────────
  {
    let calls = 0;
    coursesService.generate = (async (...args: Parameters<typeof originalGenerate>) => {
      calls++;
      if (calls < 3) throw Object.assign(new Error('simulated transient failure'), { retryable: true });
      return originalGenerate(...args);
    }) as typeof originalGenerate;

    const retryUser = 12;
    const r = await postCourse(tokenFor(retryUser), { area: 35, days: 1, transport: 'car' });
    const done = await waitForJob(tokenFor(retryUser), r.json.jobId);
    check('일시 장애 2회 후 재시도로 결국 완료됨', done.json.state === 'completed' && calls === 3, `state=${done.json.state}, calls=${calls}`);

    coursesService.generate = originalGenerate;
  }

  // ── (B)③ 재시도 안 함 — 재시도 가치 없는 실패(retryable:false)는 즉시 종결(attempts 낭비 없음) ──
  {
    let calls = 0;
    coursesService.generate = (async () => {
      calls++;
      throw Object.assign(new Error('simulated permanent failure'), { retryable: false });
    }) as typeof originalGenerate;

    const failUser = 13;
    const r = await postCourse(tokenFor(failUser), { area: 35, days: 1, transport: 'car' });
    const done = await waitForJob(tokenFor(failUser), r.json.jobId);
    check('재시도 가치 없는 실패는 1회만 시도하고 즉시 실패 처리(UnrecoverableError)', done.json.state === 'failed' && calls === 1, `state=${done.json.state}, calls=${calls}`);
    check('실패 사유가 응답에 노출됨', typeof done.json.error === 'string' && done.json.error.includes('simulated permanent failure'), `error=${done.json.error}`);

    coursesService.generate = originalGenerate;
  }

  // ── (B)④ 중복 작업 차단 — 진행 중엔 dedup, 완료 후엔 재생성 허용 ──────────────────────
  {
    const dedupUser = 14;
    const dto = { area: 6, days: 1, transport: 'car' as const }; // 부산 — 위 테스트들과 area 겹치지 않게 구분
    const before = await prisma.course.count({ where: { userId: BigInt(dedupUser), targetArea: dto.area } });

    const first = await postCourse(tokenFor(dedupUser), dto);
    const second = await postCourse(tokenFor(dedupUser), dto); // 곧바로 같은 요청 — 진행 중이어야 정상
    check('진행 중 동일 요청은 같은 jobId 반환(dedup)', first.json.jobId === second.json.jobId, `first=${first.json.jobId}, second=${second.json.jobId}`);

    await waitForJob(tokenFor(dedupUser), first.json.jobId);
    const afterFirst = await prisma.course.count({ where: { userId: BigInt(dedupUser), targetArea: dto.area } });
    check('dedup 덕분에 진행 중 중복 요청으로 Course 가 2개 생기지 않음', afterFirst === before + 1, `before=${before}, afterFirst=${afterFirst}`);

    const third = await postCourse(tokenFor(dedupUser), dto); // 완료된 뒤 같은 요청 — 이번엔 재생성돼야 함
    // jobId 는 (userId+dto) 해시라 같은 요청이면 문자열 자체는 항상 같음(의도된 설계) — 진짜 확인할 건
    // "차단 안 되고 실제로 다시 돌았는지" 이므로 상태가 다시 waiting 부터 새로 시작하는지로 판단.
    check('완료 후 같은 요청은 다시 대기 상태부터 새로 시작(dedup 이 영구 차단 아님)', third.json.state === 'waiting', `state=${third.json.state}`);
    await waitForJob(tokenFor(dedupUser), third.json.jobId);
    const afterThird = await prisma.course.count({ where: { userId: BigInt(dedupUser), targetArea: dto.area } });
    check('완료 후 재생성 요청이 실제로 새 Course 를 만듦', afterThird === before + 2, `afterThird=${afterThird}`);
  }

  // ── 일반 API 가 코스 작업 중에도 안 막히는지 ─────────────────────────────────────
  {
    const busyUser = 15;
    // await 없이 발사만 — 처리 도중(수 초) 다른 엔드포인트가 빠르게 응답하는지 확인
    void postCourse(tokenFor(busyUser), { area: 1, days: 1, transport: 'car' });
    await new Promise((r) => setTimeout(r, 200)); // 워커가 실제로 집어가서 처리를 시작할 시간
    const healthDuring = await getJson('/health');
    const placesDuring = await getJson('/api/v1/places/search?q=경복궁', tokenFor(busyUser));
    check('코스 작업이 처리되는 동안 /health 가 빠르게 응답', healthDuring.status === 200 && healthDuring.elapsedMs < 1000, `status=${healthDuring.status}, elapsed=${healthDuring.elapsedMs}ms`);
    check('코스 작업이 처리되는 동안 /places/search 도 빠르게 응답(안 막힘)', placesDuring.status === 200 && placesDuring.elapsedMs < 3000, `status=${placesDuring.status}, elapsed=${placesDuring.elapsedMs}ms`);
  }

  // 테스트로 만든 코스 정리
  await prisma.course.deleteMany({ where: { userId: { gte: 10n, lte: 15n }, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } } });

  console.log(`\n${pass}/${pass + fail} 통과`);
  await prisma.$disconnect();
  await app.close();
  await redisServer.stop();
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
