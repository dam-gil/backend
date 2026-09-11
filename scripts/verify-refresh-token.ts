/**
 * MP 흡수 P5(MP-BE-021 — 기기별 로그아웃) 검증(2026-08-14) — 실 Nest HTTP 서버(main.ts와 동일
 * 부트스트랩)로 확인한다(재구현 아님). 합성 JWT가 아니라 실제 /auth/signup·/auth/login·/auth/refresh
 * 호출로 RefreshToken row가 진짜 생기게 해서 검증(다른 verify 스크립트의 jwt.sign() 직접 생성과 다름).
 * - 2세션(같은 계정으로 signup 1회 + login 1회 = 2기기 모사) → current_device 로그아웃 시 그 세션만
 *   refresh 401, 다른 세션은 refresh 계속 됨 → all_devices 로그아웃 시 남은 세션도 401.
 * - 하위호환: RefreshToken row 없이 서명·tokenVersion만 맞는 "구식" 토큰은 401(강제 재로그인).
 * - P4 연동: 탈퇴 시 refresh 401 + refresh_tokens orphan 0(purge).
 * - login/signup/refresh 정상 흐름 회귀(kakao는 실제 카카오 API 필요해 스크립트 자동화 범위 밖 —
 *   kakaoLogin()/kakaoOAuthCallback()도 동일한 issueTokens()를 거치므로 이 회귀로 간접 커버됨).
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run refresh-token:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('refresh-token:verify');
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

const PORT = 3192; // account-deletion(3193)·settings(3194)·profile(3195)·trips(3196)·queue(3197)·engine(3198)·ratelimit(3199) 과 안 겹침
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
  const EMAIL = 'verify-p5-refresh-token@test.local';
  const PASSWORD = 'verify-pw-12345678';
  const AGREEMENTS = { terms: true, privacy: true, age14: true };

  // 이전 실행 잔여 제거(재실행 안전)
  const prior = await prisma.user.findUnique({ where: { email: EMAIL } });
  if (prior) {
    await prisma.refreshToken.deleteMany({ where: { userId: prior.id } });
    await prisma.accountDeletionJob.deleteMany({ where: { userId: prior.id } });
    await prisma.userProfile.deleteMany({ where: { userId: prior.id } });
    await prisma.userAgreement.deleteMany({ where: { userId: prior.id } });
    await prisma.user.delete({ where: { id: prior.id } });
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  try {
    // ── 회귀: 실제 signup — 세션 A(=기기 1) ──
    const signup = await hit('/api/v1/auth/signup', { method: 'POST', body: { email: EMAIL, password: PASSWORD, nickname: 'p5_verify', agreements: AGREEMENTS } });
    check('회귀 — signup 201 + 토큰쌍 발급', signup.status === 201 && typeof signup.json?.access === 'string' && typeof signup.json?.refresh === 'string', `status=${signup.status}`);
    const sessionA = signup.json as { access: string; refresh: string };
    const userId = BigInt(jwt.decode(sessionA.access) ? (jwt.decode(sessionA.access) as any).sub : 0);
    await sleep(450);

    const rowsAfterSignup = await prisma.refreshToken.findMany({ where: { userId } });
    check('signup 시 RefreshToken row 1개 생성됨', rowsAfterSignup.length === 1, `count=${rowsAfterSignup.length}`);

    // ── 회귀: 실제 login — 세션 B(=기기 2, 같은 계정 다른 기기 모사) ──
    const login = await hit('/api/v1/auth/login', { method: 'POST', body: { email: EMAIL, password: PASSWORD } });
    check('회귀 — login 201 + 토큰쌍 발급', login.status === 201 && typeof login.json?.access === 'string', `status=${login.status}`);
    let sessionB = login.json as { access: string; refresh: string };
    await sleep(450);

    const rowsAfterLogin = await prisma.refreshToken.findMany({ where: { userId } });
    check('login 시 RefreshToken row가 하나 더 생겨 총 2개(=2세션)', rowsAfterLogin.length === 2, `count=${rowsAfterLogin.length}`);

    // ── 회귀: refresh 정상 동작 + in-place 갱신(row 개수 안 늘어남) ──
    const refreshB = await hit('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken: sessionB.refresh } });
    check('회귀 — refresh 201 + 새 토큰쌍', refreshB.status === 201 && typeof refreshB.json?.refresh === 'string', `status=${refreshB.status}`);
    sessionB = refreshB.json; // 이후 세션 B는 이 새 토큰으로 계속
    await sleep(450);
    const rowsAfterRefresh = await prisma.refreshToken.findMany({ where: { userId } });
    check('refresh는 새 row를 안 만들고 기존 row를 갱신(in-place, §2) — 여전히 2개', rowsAfterRefresh.length === 2, `count=${rowsAfterRefresh.length}`);

    // ── MP-BE-021: current_device 로그아웃 — 세션 A만 ──
    const logoutCurrent = await hit('/api/v1/auth/logout', { method: 'POST', token: sessionA.access, body: { scope: 'current_device', refreshToken: sessionA.refresh } });
    check('MP-BE-021 current_device 로그아웃 200 + 성공여부 반환', logoutCurrent.status === 200 && logoutCurrent.json?.success === true && logoutCurrent.json?.scope === 'current_device', `status=${logoutCurrent.status} body=${JSON.stringify(logoutCurrent.json)}`);
    await sleep(450);

    const refreshAAfterLogout = await hit('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken: sessionA.refresh } });
    check('로그아웃한 세션 A는 refresh 401', refreshAAfterLogout.status === 401, `status=${refreshAAfterLogout.status} body=${JSON.stringify(refreshAAfterLogout.json)}`);
    await sleep(450);

    const refreshBStillOk = await hit('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken: sessionB.refresh } });
    check('MP-BE-021 핵심 — 세션 B(다른 기기)는 안 끊기고 refresh 계속 됨', refreshBStillOk.status === 201, `status=${refreshBStillOk.status} body=${JSON.stringify(refreshBStillOk.json)}`);
    sessionB = refreshBStillOk.json;
    await sleep(450);

    // ── MP-BE-021: all_devices 로그아웃 — 남은 세션 B도 막힘 ──
    const logoutAll = await hit('/api/v1/auth/logout', { method: 'POST', token: sessionB.access });
    check('scope 생략 시 기본 all_devices(하위호환) + 200', logoutAll.status === 200 && logoutAll.json?.success === true && logoutAll.json?.scope === 'all_devices', `status=${logoutAll.status} body=${JSON.stringify(logoutAll.json)}`);
    await sleep(450);

    const refreshBAfterAll = await hit('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken: sessionB.refresh } });
    check('all_devices 로그아웃 후 남은 세션도 refresh 401(재로그인해야 이용 가능)', refreshBAfterAll.status === 401, `status=${refreshBAfterAll.status}`);

    // ── 하위호환(§4) — RefreshToken row 없이 서명·tokenVersion만 맞는 "구식" 토큰 ──
    const userRow = await prisma.user.findUnique({ where: { id: userId } });
    const legacyStyleToken = jwt.sign({ sub: userId.toString(), typ: 'refresh', ver: userRow!.tokenVersion }, process.env.JWT_SECRET!, { expiresIn: '10m' });
    const legacyAttempt = await hit('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken: legacyStyleToken } });
    check(
      '하위호환 — row 없는 구식 스타일 토큰은 서명/tokenVersion 맞아도 401(강제 재로그인)',
      legacyAttempt.status === 401 && legacyAttempt.json?.error?.code === 'TOKEN_REVOKED',
      `status=${legacyAttempt.status} body=${JSON.stringify(legacyAttempt.json)}`,
    );
    await sleep(450);

    // ── 같은 초 이중 발급(jti 회귀) ──
    // ⚠️ 이 블록이 이 스크립트의 핵심 회귀 방지선이다. jti 도입 전에는 refresh 페이로드가
    // {sub,typ,ver,iat,exp} 로 전부 결정론적이라, 같은 유저가 **같은 초에** 두 번 발급받으면
    // iat 까지 같아져 토큰 문자열이 완전히 동일해지고 → 같은 sha256 → tokenHash UNIQUE 위반 →
    // 409 CONFLICT 로 로그인이 실패했다(실배포된 버그).
    // 기존 검증은 signup 과 login 사이에 sleep(450) 이 있어서 대부분 초 경계를 넘어가 이 케이스를
    // 우연히 비켜갔다 — 그래서 여기서는 **의도적으로 sleep 없이** 붙여서 호출한다.
    const SAME_SEC_EMAIL = 'verify-p5-same-second@test.local';
    const prevSameSec = await prisma.user.findUnique({ where: { email: SAME_SEC_EMAIL } });
    if (prevSameSec) {
      await prisma.refreshToken.deleteMany({ where: { userId: prevSameSec.id } });
      await prisma.accountDeletionJob.deleteMany({ where: { userId: prevSameSec.id } });
      await prisma.userProfile.deleteMany({ where: { userId: prevSameSec.id } });
      await prisma.userAgreement.deleteMany({ where: { userId: prevSameSec.id } });
      await prisma.user.delete({ where: { id: prevSameSec.id } });
    }

    // (1) 가입 직후 곧바로 로그인 — sleep 없이 연속 호출
    const ssSignup = await hit('/api/v1/auth/signup', { method: 'POST', body: { email: SAME_SEC_EMAIL, password: PASSWORD, nickname: 'same_sec_verify', agreements: AGREEMENTS } });
    const ssLogin = await hit('/api/v1/auth/login', { method: 'POST', body: { email: SAME_SEC_EMAIL, password: PASSWORD } });
    const ssUserId = BigInt((jwt.decode(ssSignup.json.access) as any).sub);
    const sameSecond = (jwt.decode(ssSignup.json.refresh) as any).iat === (jwt.decode(ssLogin.json?.refresh ?? '') as any)?.iat;
    check(
      'jti 회귀 — 가입 직후 즉시 로그인 둘 다 성공(409 없음)',
      ssSignup.status === 201 && ssLogin.status === 201,
      `signup=${ssSignup.status} login=${ssLogin.status} error=${JSON.stringify(ssLogin.json?.error)}`,
    );
    check(
      '두 토큰이 서로 다름(jti 로 고유화) — 같은 초 발급이었는지도 함께 보고',
      ssSignup.json?.refresh !== ssLogin.json?.refresh,
      `같은초발급=${sameSecond} (같은 초였다면 jti 없이는 반드시 실패했을 케이스)`,
    );
    const ssRows = await prisma.refreshToken.count({ where: { userId: ssUserId } });
    check('두 세션이 각각 RefreshToken row 로 남음(2개)', ssRows === 2, `count=${ssRows}`);
    await sleep(2100);

    // (2) 동시 2발급 — Promise.all 로 진짜 병렬(같은 초가 거의 확실)
    const [par1, par2] = await Promise.all([
      hit('/api/v1/auth/login', { method: 'POST', body: { email: SAME_SEC_EMAIL, password: PASSWORD } }),
      hit('/api/v1/auth/login', { method: 'POST', body: { email: SAME_SEC_EMAIL, password: PASSWORD } }),
    ]);
    check(
      'jti 회귀 — 동시 2발급 둘 다 성공(409 없음)',
      par1.status === 201 && par2.status === 201,
      `p1=${par1.status} p2=${par2.status} e1=${JSON.stringify(par1.json?.error)} e2=${JSON.stringify(par2.json?.error)}`,
    );
    check('동시 발급된 두 토큰도 서로 다름', par1.json?.refresh !== par2.json?.refresh);

    // 둘 다 실제로 쓸 수 있어야 함(문자열만 다른 게 아니라 각각 유효한 세션)
    await sleep(2100);
    const par1Refresh = await hit('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken: par1.json.refresh } });
    const par2Refresh = await hit('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken: par2.json.refresh } });
    check('동시 발급된 두 세션이 각각 독립적으로 refresh 됨', par1Refresh.status === 201 && par2Refresh.status === 201, `p1=${par1Refresh.status} p2=${par2Refresh.status}`);

    await prisma.refreshToken.deleteMany({ where: { userId: ssUserId } });
    await prisma.userProfile.deleteMany({ where: { userId: ssUserId } });
    await prisma.userAgreement.deleteMany({ where: { userId: ssUserId } });
    await prisma.user.delete({ where: { id: ssUserId } });
    await sleep(2100);

    // ── P4 연동 무회귀 — 탈퇴 시 refresh_tokens purge + 세션 전부 401 ──
    const reLogin = await hit('/api/v1/auth/login', { method: 'POST', body: { email: EMAIL, password: PASSWORD } });
    const sessionForDeletion = reLogin.json as { access: string; refresh: string };
    await sleep(450);
    const rowsBeforeDeletion = await prisma.refreshToken.findMany({ where: { userId } });
    check('탈퇴 전 RefreshToken row 존재(재로그인으로 새로 생성됨)', rowsBeforeDeletion.length >= 1, `count=${rowsBeforeDeletion.length}`);

    const deleteRes = await hit('/api/v1/account', { method: 'DELETE', token: sessionForDeletion.access });
    check('P4 탈퇴 확정 200', deleteRes.status === 200, `status=${deleteRes.status}`);
    await sleep(450);

    const refreshAfterDeletion = await hit('/api/v1/auth/refresh', { method: 'POST', body: { refreshToken: sessionForDeletion.refresh } });
    check('P4 무회귀 — 탈퇴 후 refresh 401', refreshAfterDeletion.status === 401, `status=${refreshAfterDeletion.status}`);

    const rowsAfterDeletion = await prisma.refreshToken.findMany({ where: { userId } });
    check('P4 무회귀 — 탈퇴 후 refresh_tokens orphan 0(purge)', rowsAfterDeletion.length === 0, `count=${rowsAfterDeletion.length}`);
  } finally {
    await app.close();
    const leftoverUser = await prisma.user.findUnique({ where: { email: EMAIL } });
    if (leftoverUser) {
      await prisma.refreshToken.deleteMany({ where: { userId: leftoverUser.id } });
      await prisma.accountDeletionJob.deleteMany({ where: { userId: leftoverUser.id } });
    }
    await prisma.$disconnect();
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
