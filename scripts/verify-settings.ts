/**
 * MP 흡수 P6(MP-BE-018/019/020 — 설정·피드백·서비스 문서) 검증(2026-08-13) — 실 Nest HTTP
 * 서버(main.ts와 동일 부트스트랩)로 확인한다(재구현 아님).
 * MP-BE-018: GET /settings가 고정 메뉴 + 문서 3종의 현재 활성 버전(version/url)을 함께 반환.
 * MP-BE-019: 유형별 피드백 저장, 유형/내용(1~2000자) 서버검증, 인증 필요, 분당 3회 반복 제출
 * 제한(@Throttle 재사용 — 4번째 요청 429), 계정삭제 시 orphan 없음(purge).
 * MP-BE-020: 문서 활성 버전 조회, 관리자(AdminGuard) 게시 시 이전 버전은 비활성화만(삭제 안 함,
 * 이력 보존)하고 새 버전이 활성 전환, 비관리자/비인증은 게시 거부.
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run settings:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('settings:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

const ADMIN_USER = 90201;
process.env.ADMIN_USER_IDS = String(ADMIN_USER); // AdminGuard가 ConfigService로 읽음 — 앱 부트스트랩 전에 세팅

import * as jwt from 'jsonwebtoken';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';

(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

const PORT = 3194; // profile(3195)·trips(3196)·queue(3197)·engine(3198)·ratelimit(3199) 과 안 겹치는 전용 포트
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
  const TEST_USER = 90200;
  const VALIDATION_USER = 90202;
  const token = tokenFor(TEST_USER);
  const adminToken = tokenFor(ADMIN_USER);
  const validationToken = tokenFor(VALIDATION_USER);

  await prisma.user.upsert({
    where: { id: BigInt(TEST_USER) },
    create: { id: BigInt(TEST_USER), email: `verify-settings-${TEST_USER}@test.local`, nickname: '설정검증' },
    update: { deletedAt: null, status: 'active' },
  });
  await prisma.user.upsert({
    where: { id: BigInt(ADMIN_USER) },
    create: { id: BigInt(ADMIN_USER), email: `verify-settings-admin-${ADMIN_USER}@test.local`, nickname: '설정검증관리자' },
    update: { deletedAt: null, status: 'active' },
  });
  await prisma.user.upsert({
    where: { id: BigInt(VALIDATION_USER) },
    create: { id: BigInt(VALIDATION_USER), email: `verify-settings-val-${VALIDATION_USER}@test.local`, nickname: '설정검증용' },
    update: { deletedAt: null, status: 'active' },
  });

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  try {
    // ── MP-BE-020: 초기 활성 버전 하나 확보(seed 스크립트 미실행 환경 대비 — 여기서도 admin publish로 만듦) ──
    const initialPublish = await hit('/api/v1/settings/documents', {
      method: 'POST',
      token: adminToken,
      body: { documentType: 'guide', version: 'verify-1.0', url: 'https://verify.example/guide-1.0', effectiveAt: new Date().toISOString() },
    });
    check('MP-BE-020 관리자 문서 최초 게시 201 + isActive=true', initialPublish.status === 201 && initialPublish.json?.isActive === true, `status=${initialPublish.status} body=${JSON.stringify(initialPublish.json)}`);
    await sleep(450);

    // ── MP-BE-018: 설정 메뉴 + 문서 활성 버전 반환(020 연동) ──
    const settings = await hit('/api/v1/settings');
    const guideMenuItem = settings.json?.menu?.find((m: any) => m.key === 'guide');
    check(
      'MP-BE-018 설정 메뉴 6항목(feedback/guide/terms/privacy_policy/logout/withdrawal) 포함',
      ['feedback', 'guide', 'terms', 'privacy_policy', 'logout', 'withdrawal'].every((k) => settings.json?.menu?.some((m: any) => m.key === k)),
      `keys=${settings.json?.menu?.map((m: any) => m.key)}`,
    );
    check(
      '문서 메뉴 항목의 version/url이 방금 게시한 활성 버전과 정확히 일치(018↔020 연동)',
      guideMenuItem?.version === 'verify-1.0' && guideMenuItem?.url === 'https://verify.example/guide-1.0',
      `guideMenuItem=${JSON.stringify(guideMenuItem)}`,
    );
    check('비인증으로도 설정 조회 가능(약관/개인정보는 로그인 없이도)', settings.status === 200, `status=${settings.status}`);
    await sleep(450);

    // ── MP-BE-020: 단건 활성 문서 조회 ──
    const docGet = await hit('/api/v1/settings/documents/guide');
    check('문서 단건 조회 200 + 현재 활성 버전', docGet.status === 200 && docGet.json?.version === 'verify-1.0' && docGet.json?.isActive === true, `status=${docGet.status} body=${JSON.stringify(docGet.json)}`);
    await sleep(450);

    // 비관리자는 게시 거부(403), 비인증은 401
    const publishByNonAdmin = await hit('/api/v1/settings/documents', {
      method: 'POST',
      token,
      body: { documentType: 'guide', version: 'hacked-2.0', url: 'https://evil.example', effectiveAt: new Date().toISOString() },
    });
    check('비관리자의 문서 게시는 403', publishByNonAdmin.status === 403, `status=${publishByNonAdmin.status}`);
    await sleep(450);
    const publishUnauth = await hit('/api/v1/settings/documents', {
      method: 'POST',
      body: { documentType: 'guide', version: 'x', url: 'https://x', effectiveAt: new Date().toISOString() },
    });
    check('비인증 문서 게시는 401', publishUnauth.status === 401, `status=${publishUnauth.status}`);
    await sleep(450);

    // 새 버전 게시 — 이전 버전은 비활성화(삭제 안 됨, 이력 보존)만 되고 새 버전이 활성 전환
    const oldActiveId = docGet.json.id;
    const republish = await hit('/api/v1/settings/documents', {
      method: 'POST',
      token: adminToken,
      body: { documentType: 'guide', version: 'verify-2.0', url: 'https://verify.example/guide-2.0', effectiveAt: new Date().toISOString() },
    });
    check('새 버전 게시 201 + isActive=true', republish.status === 201 && republish.json?.isActive === true && republish.json?.version === 'verify-2.0', `status=${republish.status} body=${JSON.stringify(republish.json)}`);
    await sleep(450);

    const oldDocRow = await prisma.serviceDocument.findUnique({ where: { id: BigInt(oldActiveId) } });
    check('이전 버전은 삭제 안 되고 isActive=false로만 전환(이력 보존)', oldDocRow !== null && oldDocRow.isActive === false, `exists=${oldDocRow !== null} isActive=${oldDocRow?.isActive}`);

    const docGetAfter = await hit('/api/v1/settings/documents/guide');
    check('재조회 시 새 버전이 현재 활성 버전', docGetAfter.json?.version === 'verify-2.0', `version=${docGetAfter.json?.version}`);
    await sleep(450);

    const settingsAfter = await hit('/api/v1/settings');
    const guideMenuItemAfter = settingsAfter.json?.menu?.find((m: any) => m.key === 'guide');
    check('설정 메뉴도 새 버전으로 즉시 반영(URL 하드코딩 없음)', guideMenuItemAfter?.version === 'verify-2.0', `version=${guideMenuItemAfter?.version}`);
    await sleep(450);

    // ── MP-BE-019: 피드백 등록 — 유형/내용 검증(전용 사용자로 분리 — 반복제한 예산과 안 섞이게) ──
    const feedbackUnauth = await hit('/api/v1/settings/feedback', { method: 'POST', body: { type: 'other', content: '익명 피드백' } });
    check('비인증 피드백 등록은 401', feedbackUnauth.status === 401, `status=${feedbackUnauth.status}`);
    await sleep(450);

    const feedbackBadType = await hit('/api/v1/settings/feedback', { method: 'POST', token: validationToken, body: { type: 'not_a_type', content: '내용' } });
    check('알 수 없는 유형은 400', feedbackBadType.status === 400, `status=${feedbackBadType.status}`);
    await sleep(450);

    const feedbackEmpty = await hit('/api/v1/settings/feedback', { method: 'POST', token: validationToken, body: { type: 'other', content: '' } });
    check('빈 내용은 400(필수값 검증)', feedbackEmpty.status === 400, `status=${feedbackEmpty.status}`);
    await sleep(450);

    const feedbackTooLong = await hit('/api/v1/settings/feedback', { method: 'POST', token: validationToken, body: { type: 'other', content: 'a'.repeat(2001) } });
    check('내용 2001자는 400(최대 2000자 검증)', feedbackTooLong.status === 400, `status=${feedbackTooLong.status}`);
    await sleep(2100);

    // ── MP-BE-019: 정상 등록 + 반복 제출 제한(분당 3회, TEST_USER 예산 전용 — 위 검증 호출과 안 섞임) ──
    const feedbackOk = await hit('/api/v1/settings/feedback', { method: 'POST', token, body: { type: 'bug_report', content: '지도가 가끔 안 떠요' } });
    check('MP-BE-019 정상 피드백 등록 201', feedbackOk.status === 201 && feedbackOk.json?.type === 'bug_report' && typeof feedbackOk.json?.feedbackId === 'string', `status=${feedbackOk.status} body=${JSON.stringify(feedbackOk.json)}`);
    const rep2 = await hit('/api/v1/settings/feedback', { method: 'POST', token, body: { type: 'feature_request', content: '다크모드 추가해주세요' } });
    const rep3 = await hit('/api/v1/settings/feedback', { method: 'POST', token, body: { type: 'service_opinion', content: '전반적으로 만족합니다' } });
    const rep4 = await hit('/api/v1/settings/feedback', { method: 'POST', token, body: { type: 'other', content: '네 번째 제출' } });
    check(
      'MP-BE-019 분당 3회 초과 시 429(RATE_LIMITED) — 4번째 요청(feedbackOk 포함 누적 4건째)',
      rep2.status === 201 && rep3.status === 201 && rep4.status === 429 && rep4.json?.error?.code === 'RATE_LIMITED',
      `rep2=${rep2.status} rep3=${rep3.status} rep4=${rep4.status} error=${JSON.stringify(rep4.json?.error)}`,
    );
    await sleep(450);

    // ── purge: 계정삭제 후 feedbacks orphan 없음 ──
    // MP 흡수 P4 — AccountDeletionJob은 감사로그라 purge 대상에서 제외돼 이전 실행 것이 남아있으면
    // confirmDeletion()이 멱등하게 그 job을 그대로 반환하고 이번 실행 데이터는 실제로 안 지움(재현된
    // 버그, trips:verify와 동일 이유) — 실행 전 명시적으로 정리.
    await prisma.accountDeletionJob.deleteMany({ where: { userId: BigInt(TEST_USER) } });
    const purge = await hit('/api/v1/account', { method: 'DELETE', token });
    check('계정삭제 200', purge.status === 200, `status=${purge.status}`);
    const feedbacksAfterPurge = await prisma.feedback.findMany({ where: { userId: BigInt(TEST_USER) } });
    check('계정삭제 후 feedbacks orphan 없음', feedbacksAfterPurge.length === 0, `count=${feedbacksAfterPurge.length}`);
  } finally {
    await app.close();
    await prisma.user.deleteMany({ where: { id: { in: [BigInt(TEST_USER), BigInt(ADMIN_USER), BigInt(VALIDATION_USER)] } } });
    await prisma.$disconnect();
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
