/**
 * 문의 운영자 답변(⑤') 검증 — 2026-09-17 (애플 재심사 대응).
 *
 * 닫으려는 구멍: 문의·피드백이 접수만 되고 **아무도 읽지 않는 채 DB 에만 쌓였다**
 * (admin read/reply 라우트가 0개였다). 여기서 보는 건 "운영자가 답변하면 그게 실제로
 * 사용자 화면(GET /inquiries/me)까지 도달하는가" 라는 **루프 전체**다.
 *
 * ⚠️ 대조군을 쓴다(verify-block-coverage / verify-admin-moderation 의 교훈): 답변한 문의만 보면
 * "전부 answered 로 보이는" 버그를 통과시킨다. 답변 안 한 문의 U 를 나란히 두고 **A 는 답변이
 * 보이고 U 는 여전히 미답변(null/open)** 인지 함께 본다.
 *
 * ⚠️ 앱(PrismaService)도 같은 커넥션 옵션을 쓰게 process.env 를 바꾼다 — write 가 많은 스크립트에서
 * 이걸 빠뜨리면 로컬 PGlite 가 `prepared statement "sNN" does not exist` 로 죽어 400/500 이 섞여
 * 나오고, 빈 응답을 "정상"으로 오독하게 된다(verify-admin-moderation 에서 실제로 겪음).
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('inquiry-reply:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3216, BASE = `http://127.0.0.1:${PORT}`;
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const ADMIN = 91600n, U = 91601n;
const USERS: [bigint, string][] = [[ADMIN, '문의검증운영자'], [U, '문의검증사용자']];
process.env.ADMIN_USER_IDS = String(ADMIN); // AdminGuard 는 ConfigService 로 읽음 — 부트스트랩 전에 세팅

async function cleanup() {
  const ids = USERS.map(([id]) => id);
  await prisma.inquiry.deleteMany({ where: { OR: [{ userId: { in: ids } }, { userId: null, body: { startsWith: '문의검증' } }] } });
  await prisma.feedback.deleteMany({ where: { userId: { in: ids } } });
}

async function main() {
  for (const [id, nickname] of USERS) {
    await prisma.user.upsert({
      where: { id },
      create: { id, email: `inq-${id}@test.local`, nickname },
      update: { deletedAt: null, status: 'active', nickname, isTest: false },
    });
  }
  await cleanup();

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const tok = (id: bigint) => 'Bearer ' + jwt.sign({ sub: String(id) }, process.env.JWT_SECRET!, { expiresIn: '15m' });
  const req = async (method: string, u: string, who?: bigint, body?: unknown) => {
    const r = await fetch(BASE + u, {
      method,
      headers: { ...(who ? { Authorization: tok(who) } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const get = (u: string, who?: bigint) => req('GET', u, who);

  // ── 0. 접수 — A=답변할 문의, U2=대조군(답변 안 함) ──
  const mk = async (label: string) => {
    const r = await req('POST', '/api/v1/inquiries', U, { kind: 'error', body: `문의검증 ${label}` });
    check(`⓪ 문의 접수(${label}) — 201`, r.status === 201, `status=${r.status}`);
    return String(r.json?.id);
  };
  const A = await mk('답변대상');
  const C = await mk('대조군');
  await sleep(200);

  // ── 1. 접수 직후 사용자 화면 — 미답변 상태가 정확한가 ──
  const mine0 = await get('/api/v1/inquiries/me', U);
  const byId0 = new Map((mine0.json ?? []).map((x: any) => [String(x.id), x]));
  check('① /inquiries/me — 접수한 문의가 보인다', byId0.has(A) && byId0.has(C), `ids=${[...byId0.keys()]}`);
  check('① /inquiries/me — 미답변이면 status=open', (byId0.get(A) as any)?.status === 'open');
  check('① /inquiries/me — 미답변이면 adminReply/repliedAt 이 null',
    (byId0.get(A) as any)?.adminReply === null && (byId0.get(A) as any)?.repliedAt === null);
  check('① /inquiries/me — repliedBy 는 응답에 없다(운영자 내부 id 비노출)',
    !Object.prototype.hasOwnProperty.call(byId0.get(A) ?? {}, 'repliedBy'),
    `keys=${Object.keys(byId0.get(A) ?? {})}`);
  await sleep(200);

  // ── 2. 운영자 문의함 ──
  const box = await get('/api/v1/admin/inquiries?status=open&pageSize=50', ADMIN);
  check('② GET /admin/inquiries — 200', box.status === 200, `status=${box.status}`);
  const boxIds = (box.json?.items ?? []).map((x: any) => String(x.id));
  check('② 문의함 — 접수한 문의 2건이 보인다', boxIds.includes(A) && boxIds.includes(C), `ids=${boxIds}`);
  check('② 문의함 — total 이 온다(미답변 N건 표시용)', typeof box.json?.total === 'number', `total=${box.json?.total}`);
  const itemA = (box.json?.items ?? []).find((x: any) => String(x.id) === A);
  check('② 문의함 — 문의자 닉네임이 조인돼 온다', itemA?.user?.id === String(U) && itemA?.user?.nickname === '문의검증사용자',
    `user=${JSON.stringify(itemA?.user)}`);
  await sleep(200);

  // ── 3. 무인증/비운영자 차단 ──
  check('③ /admin/inquiries — 토큰 없으면 401', (await get('/api/v1/admin/inquiries')).status === 401);
  check('③ /admin/inquiries — 일반 사용자는 403', (await get('/api/v1/admin/inquiries', U)).status === 403);
  check('③ /admin/feedbacks — 토큰 없으면 401', (await get('/api/v1/admin/feedbacks')).status === 401);
  check('③ reply — 토큰 없으면 401',
    (await req('POST', `/api/v1/admin/inquiries/${A}/reply`, undefined, { reply: 'x' })).status === 401);
  check('③ reply — 일반 사용자는 403',
    (await req('POST', `/api/v1/admin/inquiries/${A}/reply`, U, { reply: 'x' })).status === 403);
  await sleep(200);

  // ── 4. 답변 → open→answered 전이 ──
  const REPLY = '확인했습니다. 해당 오류는 수정되었습니다.';
  const rep = await req('POST', `/api/v1/admin/inquiries/${A}/reply`, ADMIN, { reply: REPLY });
  check('④ reply — 200', rep.status === 200, `status=${rep.status}`);
  check('④ reply — status 가 open → answered 로 전이', rep.json?.status === 'answered', `status=${rep.json?.status}`);
  check('④ reply — repliedBy 가 운영자 id 로 기록된다(감사)', rep.json?.repliedBy === String(ADMIN));
  await sleep(200);

  // ── 5. 루프 완성 — 사용자 화면에 답변이 도달하는가 (+ 대조군은 그대로) ──
  const mine1 = await get('/api/v1/inquiries/me', U);
  const byId1 = new Map((mine1.json ?? []).map((x: any) => [String(x.id), x]));
  const a1 = byId1.get(A) as any, c1 = byId1.get(C) as any;
  check('⑤ /inquiries/me — 답변 본문이 사용자에게 보인다', a1?.adminReply === REPLY, `adminReply=${a1?.adminReply}`);
  check('⑤ /inquiries/me — repliedAt 이 채워진다', a1?.repliedAt != null);
  check('⑤ /inquiries/me — status=answered', a1?.status === 'answered');
  check('⑤ /inquiries/me — 답변 후에도 repliedBy 는 여전히 응답에 없다',
    !Object.prototype.hasOwnProperty.call(a1 ?? {}, 'repliedBy'), `keys=${Object.keys(a1 ?? {})}`);
  check('⑤ 대조군 — 답변 안 한 문의는 여전히 open/null', c1?.status === 'open' && c1?.adminReply === null && c1?.repliedAt === null,
    `status=${c1?.status} reply=${c1?.adminReply}`);
  check('⑤ 정렬 — 최신순(createdAt desc) 유지', String((mine1.json ?? [])[0]?.id) === C, `first=${(mine1.json ?? [])[0]?.id}`);
  await sleep(200);

  // ── 6. 재답변 멱등(덮어쓰기) ──
  const REPLY2 = '추가 안내드립니다.';
  const rep2 = await req('POST', `/api/v1/admin/inquiries/${A}/reply`, ADMIN, { reply: REPLY2 });
  check('⑥ 재답변 — 200(answered → answered 멱등)', rep2.status === 200, `status=${rep2.status}`);
  const mine2 = await get('/api/v1/inquiries/me', U);
  const a2 = (mine2.json ?? []).find((x: any) => String(x.id) === A);
  check('⑥ 재답변 — 사용자 화면의 답변이 덮어써진다', a2?.adminReply === REPLY2, `adminReply=${a2?.adminReply}`);
  await sleep(200);

  // ── 7. 무답변 종결 + 전이 검증 ──
  const cl = await req('PATCH', `/api/v1/admin/inquiries/${C}/status`, ADMIN, { status: 'closed' });
  check('⑦ 무답변 종결 — open → closed 200', cl.status === 200 && cl.json?.status === 'closed', `status=${cl.status}`);
  const reopen = await req('PATCH', `/api/v1/admin/inquiries/${C}/status`, ADMIN, { status: 'open' });
  check('⑦ 역전이 closed → open 은 409', reopen.status === 409, `status=${reopen.status}`);
  const replyClosed = await req('POST', `/api/v1/admin/inquiries/${C}/reply`, ADMIN, { reply: '늦은 답변' });
  check('⑦ 종결된 문의에는 답변 불가 — 409 INQUIRY_CLOSED',
    replyClosed.status === 409 && replyClosed.json?.error?.code === 'INQUIRY_CLOSED',
    `status=${replyClosed.status} code=${replyClosed.json?.error?.code}`);
  await sleep(200);

  // ── 8. 탈퇴자 문의 — userId=null 이어도 목록에 뜨고 user:null ──
  const orphan = await prisma.inquiry.create({ data: { userId: null, kind: 'etc', body: '문의검증 탈퇴자문의' } });
  const box2 = await get('/api/v1/admin/inquiries?pageSize=50', ADMIN);
  const orphanItem = (box2.json?.items ?? []).find((x: any) => String(x.id) === orphan.id.toString());
  check('⑧ 탈퇴자 문의 — 운영자 목록에 뜬다', !!orphanItem, `ids=${(box2.json?.items ?? []).map((x: any) => x.id)}`);
  check('⑧ 탈퇴자 문의 — user 가 null(답변해도 볼 사람이 없음을 구분)', orphanItem?.user === null, `user=${JSON.stringify(orphanItem?.user)}`);
  await sleep(200);

  // ── 9. 피드백함 — 읽기 전용 ──
  const fb = await req('POST', '/api/v1/settings/feedback', U, { type: 'bug_report', content: '문의검증 피드백' });
  check('⑨ 피드백 접수 — 201', fb.status === 201, `status=${fb.status}`);
  const fbox = await get('/api/v1/admin/feedbacks?pageSize=50', ADMIN);
  check('⑨ GET /admin/feedbacks — 200', fbox.status === 200, `status=${fbox.status}`);
  const fitem = (fbox.json?.items ?? []).find((x: any) => x.content === '문의검증 피드백');
  check('⑨ 피드백함 — 접수한 피드백이 보인다(write-only 블랙홀 해소)', !!fitem);
  check('⑨ 피드백함 — 작성자 닉네임이 조인돼 온다', fitem?.user?.nickname === '문의검증사용자', `user=${JSON.stringify(fitem?.user)}`);
  check('⑨ 피드백함 — 일반 사용자는 403', (await get('/api/v1/admin/feedbacks', U)).status === 403);

  await app.close();
  await cleanup();
  await prisma.inquiry.deleteMany({ where: { id: orphan.id } });
  await prisma.user.deleteMany({ where: { id: { in: USERS.map(([id]) => id) } } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
