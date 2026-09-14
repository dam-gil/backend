/**
 * MP 흡수 P3(MP-BE-001/002 — 마이페이지 프로필) 검증(2026-08-12) — 실 Nest HTTP 서버(main.ts와
 * 동일 부트스트랩)로 확인한다(재구현 아님).
 * MP-BE-001: GET /users/me가 이름(nickname)·소개(bio)·식별자(id)를 반환.
 * MP-BE-002: PATCH /users/me로 이름·소개 수정, 이름 길이(1~30)/허용문자(한글·영문·숫자·공백만)
 * 서버검증, 소개 최대길이(500자) 서버검증, 변경 시 updatedAt 갱신, 인증 없이는 401(본인만).
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run profile:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('profile:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import * as jwt from 'jsonwebtoken';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';

(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

const PORT = 3195; // trips(3196)·queue(3197)·engine(3198)·ratelimit(3199) 과 안 겹치는 전용 포트
const BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}` });

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

// AppThrottlerGuard BURST_LIMIT=5/2000ms — 연속 호출 사이 페이싱(trips:verify와 동일 관례)
function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  const TEST_USER = 90101;
  const token = tokenFor(TEST_USER);

  await prisma.user.upsert({
    where: { id: BigInt(TEST_USER) },
    create: { id: BigInt(TEST_USER), email: `verify-profile-${TEST_USER}@test.local`, nickname: '프로필검증', isTest: true },
    update: { deletedAt: null, status: 'active', email: `verify-profile-${TEST_USER}@test.local`, nickname: '프로필검증', bio: null },
  });

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  try {
    // ── MP-BE-001: 이름·소개·식별자 반환 ──
    const meBefore = await hit('/api/v1/users/me', { token });
    check(
      'MP-BE-001 이름·소개·식별자 반환(소개 초기 null)',
      meBefore.status === 200 && meBefore.json?.id === String(TEST_USER) && meBefore.json?.nickname === '프로필검증' && meBefore.json?.bio === null,
      `body=${JSON.stringify(meBefore.json)}`,
    );

    // 본인만 — 인증 없이는 401
    await sleep(450);
    const unauth = await hit('/api/v1/users/me');
    check('인증 없이 조회 시 401(본인만)', unauth.status === 401, `status=${unauth.status}`);

    // ── MP-BE-002: 소개 수정 + updatedAt 갱신 ──
    const updatedAtBefore = meBefore.json.updatedAt;
    await sleep(450);
    const bioSet = await hit('/api/v1/users/me', { method: 'PATCH', token, body: { bio: '안녕하세요, 담길로 여행 기록 중입니다.' } });
    check(
      'MP-BE-002 소개 수정 200 + 반영',
      bioSet.status === 200 && bioSet.json?.bio === '안녕하세요, 담길로 여행 기록 중입니다.',
      `status=${bioSet.status} body=${JSON.stringify(bioSet.json)}`,
    );
    check('소개 수정 시 updatedAt 갱신됨', bioSet.json?.updatedAt !== updatedAtBefore, `before=${updatedAtBefore} after=${bioSet.json?.updatedAt}`);

    await sleep(450);
    const meAfter = await hit('/api/v1/users/me', { token });
    check('재조회 시 소개 그대로 반영', meAfter.json?.bio === '안녕하세요, 담길로 여행 기록 중입니다.', `bio=${meAfter.json?.bio}`);

    // 소개 최대길이(500자) 서버검증
    await sleep(450);
    const bioTooLong = await hit('/api/v1/users/me', { method: 'PATCH', token, body: { bio: 'a'.repeat(501) } });
    check('소개 501자는 400(최대 500자 검증)', bioTooLong.status === 400, `status=${bioTooLong.status}`);

    // 2026-09-11 — 닉네임 규칙이 인스타 핸들 스타일(^[a-zA-Z0-9._]+$, 2~20자)로 바뀌었다.
    // 예전엔 한글·공백을 허용하고 1~30자였다. 규칙 변경이 의도된 것이므로 단언을 실제에 맞춘다.
    // BURST_LIMIT=5/2000ms라 매 호출 사이 페이싱.
    const VALID_NICK = `prof_verify.${TEST_USER}`.slice(0, 20);
    await sleep(2100);
    const nicknameOk = await hit('/api/v1/users/me', { method: 'PATCH', token, body: { nickname: VALID_NICK } });
    check('허용문자(영문/숫자/밑줄/점)로만 된 닉네임은 200', nicknameOk.status === 200 && nicknameOk.json?.nickname === VALID_NICK, `status=${nicknameOk.status} nick=${VALID_NICK}`);

    await sleep(450);
    const nicknameTooLong = await hit('/api/v1/users/me', { method: 'PATCH', token, body: { nickname: 'a'.repeat(21) } });
    check('닉네임 21자는 400(최대 20자 검증)', nicknameTooLong.status === 400, `status=${nicknameTooLong.status}`);

    await sleep(450);
    const nicknameTooShort = await hit('/api/v1/users/me', { method: 'PATCH', token, body: { nickname: 'a' } });
    check('닉네임 1자는 400(최소 2자 검증)', nicknameTooShort.status === 400, `status=${nicknameTooShort.status}`);

    await sleep(2100);
    const nicknameBadChars = await hit('/api/v1/users/me', { method: 'PATCH', token, body: { nickname: 'name!@#$' } });
    check('특수문자 포함 닉네임은 400(허용문자 검증)', nicknameBadChars.status === 400, `status=${nicknameBadChars.status}`);

    await sleep(450);
    const nicknameKorean = await hit('/api/v1/users/me', { method: 'PATCH', token, body: { nickname: '한글닉' } });
    check('한글 닉네임은 400(새 규칙에서 불허)', nicknameKorean.status === 400, `status=${nicknameKorean.status}`);

    // 변경 안 되고 그대로인지(위 거부된 시도들이 실제로 반영 안 됐는지)
    await sleep(450);
    const meFinal = await hit('/api/v1/users/me', { token });
    check('거부된 닉네임 변경 시도는 반영 안 됨(직전 성공값 유지)', meFinal.json?.nickname === VALID_NICK, `nickname=${meFinal.json?.nickname}`);
  } finally {
    await app.close();
    await prisma.user.deleteMany({ where: { id: BigInt(TEST_USER) } });
    await prisma.$disconnect();
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
