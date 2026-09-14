/**
 * 닉네임 규칙 검증 — 인스타 핸들 스타일(^[a-zA-Z0-9._]+$, 2~20자) + 활성 유저 유일성.
 *
 * 관심사 3가지:
 *  ① 입력 검증 — 한글·공백·기타 특수문자·1자·21자 거부, 유효값 통과. signup·updateMe 둘 다.
 *  ② 중복 — 활성 유저끼리 같은 닉네임 불가(400 NICKNAME_TAKEN). 본인 수정은 막히지 않아야 한다.
 *  ③ **탈퇴자 중복 공존** — 부분 유니크라 '(탈퇴한 사용자)' 가 여럿 있어도 인덱스가 성립한다.
 *     전체 컬럼 UNIQUE 라면 불가능한 상태 — 이게 부분 인덱스를 쓴 이유다.
 *  + grandfather — 기존 위반 닉네임(DB 에 이미 저장된 값)은 그대로 읽히고 로그인도 된다.
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('nickname:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3214, BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL + '&pgbouncer=true' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const EXISTING = 91400n, LEGACY = 91401n, DEL_A = 91402n, DEL_B = 91403n;
const TAKEN_NICK = 'takenNick.01';
const tag = Date.now().toString().slice(-6);

async function cleanup() {
  await prisma.user.deleteMany({ where: { id: { in: [EXISTING, LEGACY, DEL_A, DEL_B] } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: 'nickrule-' } } });
}

async function main() {
  await cleanup();
  // 활성 유저 1명이 닉네임을 선점
  await prisma.user.create({ data: { id: EXISTING, email: 'nickrule-taken@test.local', nickname: TAKEN_NICK, isTest: true } });
  // grandfather 대상: 새 규칙 위반 닉네임을 DB 에 직접 심는다(입력 경로로는 이제 못 만든다)
  await prisma.user.create({ data: { id: LEGACY, email: 'nickrule-legacy@test.local', nickname: '한글 닉네임', isTest: true } });
  // 탈퇴자 2명이 같은 닉네임 — 부분 유니크가 아니면 존재 자체가 불가능한 상태
  for (const id of [DEL_A, DEL_B]) {
    await prisma.user.create({
      data: { id, email: `deleted+${id}@deleted.local`, nickname: '(탈퇴한 사용자)', status: 'deleted', deletedAt: new Date(), isTest: true },
    });
  }

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);
  const J = { 'Content-Type': 'application/json' };
  const signup = async (nickname: string, suffix: string) => {
    const r = await fetch(`${BASE}/api/v1/auth/signup`, {
      method: 'POST', headers: J,
      body: JSON.stringify({ email: `nickrule-${tag}-${suffix}@test.local`, password: 'nickrule2026!', nickname, agreements: { terms: true, privacy: true, age14: true } }),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const patchMe = async (userId: bigint, body: Record<string, unknown>) => {
    const r = await fetch(`${BASE}/api/v1/users/me`, {
      method: 'PATCH',
      headers: { ...J, Authorization: 'Bearer ' + jwt.sign({ sub: String(userId) }, process.env.JWT_SECRET!, { expiresIn: '10m' }) },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };

  // ── ③ 탈퇴자 중복 공존 — 부분 유니크의 존재 이유 ────────────────────
  const dupTombstones = await prisma.user.count({ where: { nickname: '(탈퇴한 사용자)', deletedAt: { not: null } } });
  check('③ 탈퇴자끼리 같은 닉네임이 공존한다(부분 유니크라 가능)', dupTombstones >= 2, `tombstone 중복=${dupTombstones}`);
  const idx = await prisma.$queryRawUnsafe<{ indexdef: string }[]>(
    `SELECT indexdef FROM pg_indexes WHERE indexname='users_nickname_active_key';`,
  );
  check('③ 부분 유니크 인덱스가 실제로 존재하고 WHERE 절이 붙어 있다',
    !!idx[0]?.indexdef?.includes('WHERE ("deletedAt" IS NULL)'), `${idx[0]?.indexdef ?? '없음'}`);

  // ── ① 입력 검증(signup) ────────────────────────────────────────────
  const invalid: [string, string, string][] = [
    ['한글닉네임', 'ko', '한글'],
    ['has space', 'sp', '공백'],
    ['bad!char', 'ex', '특수문자(!)'],
    ['a', 'one', '1자'],
    ['a'.repeat(21), 'long', '21자'],
  ];
  for (const [nick, sfx, label] of invalid) {
    const r = await signup(nick, sfx);
    check(`① signup 거부 — ${label}`, r.status === 400, `status=${r.status} msg=${JSON.stringify(r.json?.error?.message ?? r.json?.message)?.slice(0, 70)}`);
    await sleep(450);
  }
  const okNick = `valid_nick.${tag}`.slice(0, 20);
  const okRes = await signup(okNick, 'ok');
  check('① signup 통과 — 영문·숫자·밑줄·점 조합', okRes.status === 201, `status=${okRes.status} nick=${okNick}`);
  await sleep(450);
  const twoChar = await signup('ab', 'two');
  check('① signup 통과 — 경계값 2자', twoChar.status === 201, `status=${twoChar.status}`);
  await sleep(450);
  const twentyChar = await signup('a'.repeat(20), 'twenty');
  check('① signup 통과 — 경계값 20자', twentyChar.status === 201, `status=${twentyChar.status}`);
  await sleep(450);

  // ── ② 중복 ─────────────────────────────────────────────────────────
  const dup = await signup(TAKEN_NICK, 'dup');
  check('② signup 중복 거부 — 400 NICKNAME_TAKEN',
    dup.status === 400 && dup.json?.error?.code === 'NICKNAME_TAKEN', `status=${dup.status} code=${dup.json?.error?.code}`);
  await sleep(450);
  const dupPatch = await patchMe(LEGACY, { nickname: TAKEN_NICK });
  check('② updateMe 중복 거부 — 400 NICKNAME_TAKEN',
    dupPatch.status === 400 && dupPatch.json?.error?.code === 'NICKNAME_TAKEN', `status=${dupPatch.status} code=${dupPatch.json?.error?.code}`);
  await sleep(450);
  const selfSame = await patchMe(EXISTING, { nickname: TAKEN_NICK });
  check('② 본인 닉네임 그대로 재전송은 허용(자기 자신과 충돌하지 않음)', selfSame.status === 200, `status=${selfSame.status}`);
  await sleep(450);
  const bioOnly = await patchMe(EXISTING, { bio: '소개만 수정' });
  check('② 닉네임 없이 bio 만 수정하는 경로는 영향 없음', bioOnly.status === 200, `status=${bioOnly.status}`);
  await sleep(450);
  // 탈퇴자가 쓰던 닉네임은 다시 쓸 수 있어야 한다(활성만 검사하므로)
  const reuse = await signup('탈퇴한사용자'.replace(/[가-힣]/g, 'x'), 'reuse');
  check('② 탈퇴자 닉네임은 재사용 가능(활성만 검사)', reuse.status === 201, `status=${reuse.status}`);
  await sleep(450);

  // ── grandfather ────────────────────────────────────────────────────
  const legacy = await prisma.user.findUnique({ where: { id: LEGACY }, select: { nickname: true } });
  check('grandfather — 기존 위반 닉네임이 DB 에 그대로 남아 있다', legacy?.nickname === '한글 닉네임', `nickname=${legacy?.nickname}`);
  const legacyRead = await fetch(`${BASE}/api/v1/users/me`, {
    headers: { Authorization: 'Bearer ' + jwt.sign({ sub: String(LEGACY) }, process.env.JWT_SECRET!, { expiresIn: '10m' }) },
  });
  const legacyJson: any = await legacyRead.json().catch(() => null);
  check('grandfather — 위반 닉네임 유저도 조회 정상(200)', legacyRead.status === 200 && legacyJson?.nickname === '한글 닉네임', `status=${legacyRead.status}`);
  await sleep(450);
  const legacyBio = await patchMe(LEGACY, { bio: '닉네임 안 바꾸고 소개만' });
  check('grandfather — 닉네임 안 건드리면 수정도 통과', legacyBio.status === 200, `status=${legacyBio.status}`);
  await sleep(450);
  const legacyRename = await patchMe(LEGACY, { nickname: '또 한글' });
  check('grandfather — 그 유저가 닉네임을 바꾸려면 새 규칙을 통과해야 한다(400)', legacyRename.status === 400, `status=${legacyRename.status}`);

  await app.close();
  await cleanup();
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
