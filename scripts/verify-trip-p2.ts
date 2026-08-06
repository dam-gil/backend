/**
 * TR-DATA 여행기록 흡수 P2 검증(2026-08-06) — 다이어리/기록 CRUD NestJS 모듈화가 실제로 동작하는지
 * 실 Nest HTTP 서버(main.ts 와 동일 부트스트랩)로 검증한다(재구현 아님).
 * 커버 범위: TR-BE-002(상태전이) · TR-DATA-002(지역 태깅, 존재하지 않는 regionId 무시) ·
 * TR-DATA-003(record order 자동부여) · TR-BE-009(완성된 여행 기록삭제 금지) ·
 * TR-BE-001(소프트삭제 — 삭제 후 본인에게도 404, feed 미노출).
 *
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run trips:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('trips:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import * as jwt from 'jsonwebtoken';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';

// main.ts 부트스트랩을 안 거치므로 BigInt PK 직렬화 패치를 여기서도 동일하게 적용(안 하면 500)
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

const PORT = 3196; // engine(3198)·ratelimit(3199)·queue(3197) 과 안 겹치는 전용 포트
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

async function main() {
  const TEST_USER = 90001;
  const REGION_ID = 'sido:verify-p2';
  const token = tokenFor(TEST_USER);

  // 사전조건: canonical Region 시드가 아직 없는 환경이라 태깅 검증용으로 하나 직접 준비
  await prisma.region.upsert({
    where: { id: REGION_ID },
    create: { id: REGION_ID, level: 'sido', name: 'P2검증지역' },
    update: {},
  });

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  try {
    // ── TR-DATA-002: 지역 태깅(존재 region 흡수, 존재하지 않는 건 조용히 무시) ──
    const create = await hit('/api/v1/trips', {
      method: 'POST',
      token,
      body: { title: 'P2 검증 여행', regionIds: [REGION_ID, 'no-such-region'] },
    });
    check('여행 생성 201', create.status === 201, `status=${create.status}`);
    check(
      '존재하는 regionId만 흡수, 없는 건 조용히 무시',
      JSON.stringify(create.json?.regionIds) === JSON.stringify([REGION_ID]),
      `regionIds=${JSON.stringify(create.json?.regionIds)}`,
    );
    const tripId = create.json.id;

    // ── TR-BE-002: 상태전이 — 허용 안 되는 전이는 409 ──
    const badTransition = await hit(`/api/v1/trips/${tripId}/status`, { method: 'PATCH', token, body: { status: 'completed' } });
    check('recording→completed 직접전이는 409', badTransition.status === 409, `status=${badTransition.status} code=${badTransition.json?.error?.code}`);
    check('표준 에러 포맷({error:{code,message,detail}})', 'code' in (badTransition.json?.error ?? {}) && 'detail' in (badTransition.json?.error ?? {}));

    const toEditing = await hit(`/api/v1/trips/${tripId}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    check('recording→editing 200', toEditing.status === 200 && toEditing.json.status === 'editing', `status=${toEditing.status} body.status=${toEditing.json?.status}`);

    // ── TR-DATA-003: record order 자동 부여 ──
    const item1 = await hit(`/api/v1/trips/${tripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: new Date().toISOString() } });
    const item2 = await hit(`/api/v1/trips/${tripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: new Date().toISOString() } });
    check('첫 기록 order=1', item1.json?.order === 1, `order=${item1.json?.order}`);
    check('두번째 기록 order=2', item2.json?.order === 2, `order=${item2.json?.order}`);

    // ── TR-BE-009: 완성된 여행은 기록 삭제 금지(409) ──
    await hit(`/api/v1/trips/${tripId}/status`, { method: 'PATCH', token, body: { status: 'completed' } });
    const blockedDelete = await hit(`/api/v1/trips/${tripId}/items/${item1.json.id}`, { method: 'DELETE', token });
    check('완성된 여행의 기록 삭제는 409', blockedDelete.status === 409, `status=${blockedDelete.status} code=${blockedDelete.json?.error?.code}`);

    // 편집 상태로 되돌리면 삭제 가능
    await hit(`/api/v1/trips/${tripId}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    const allowedDelete = await hit(`/api/v1/trips/${tripId}/items/${item1.json.id}`, { method: 'DELETE', token });
    check('편집 상태에서는 기록 삭제 200', allowedDelete.status === 200, `status=${allowedDelete.status}`);

    // ── TR-BE-001: 소프트 삭제 — 삭제 후 본인에게도 404, list에서도 제외 ──
    const del = await hit(`/api/v1/trips/${tripId}`, { method: 'DELETE', token });
    check('여행 삭제(소프트) 200', del.status === 200 && del.json?.deleted === true, `status=${del.status}`);

    const getAfterDelete = await hit(`/api/v1/trips/${tripId}`, { token });
    check('삭제된 여행은 본인에게도 404', getAfterDelete.status === 404, `status=${getAfterDelete.status}`);

    const list = await hit('/api/v1/trips', { token });
    check('삭제된 여행은 목록에서 제외', Array.isArray(list.json) && !list.json.some((t: any) => t.id === tripId), `listIds=${list.json?.map((t: any) => t.id)}`);

    const rawTrip = await prisma.trip.findUnique({ where: { id: BigInt(tripId) } });
    check('DB엔 실제로 남아있음(하드삭제 아님) + isDeleted=true', rawTrip !== null && rawTrip.isDeleted === true, `isDeleted=${rawTrip?.isDeleted}`);
  } finally {
    await app.close();
    await prisma.trip.deleteMany({ where: { userId: BigInt(TEST_USER) } });
    await prisma.region.deleteMany({ where: { id: REGION_ID } });
    await prisma.$disconnect();
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
