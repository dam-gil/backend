/**
 * 위치기반 서비스 이용약관 문서 타입 검증 — 2026-09-19.
 *
 * `service_documents.documentType` 이 Prisma enum 이고 `GET /settings` 는 SETTINGS_MENU 를
 * 하드코딩으로 순회하므로, 새 문서 타입은 **마이그레이션 + 메뉴 배열 추가** 둘 다 필요했다.
 *
 * ⚠️ 이 스크립트의 핵심은 두 가지다:
 *   ① **순서** — 정렬 컬럼이 없어서 SETTINGS_MENU 배열 순서가 곧 응답 순서다. location_terms 가
 *      privacy_policy 바로 뒤(4번째 문서 항목)인지 인덱스로 확인한다. 배열 위치를 잘못 옮기면
 *      화면 순서가 조용히 바뀌는데, "있다/없다"만 보면 그걸 놓친다.
 *   ② **기존 6개 무변경** — 메뉴에 항목을 끼워 넣는 변경이라, 기존 key 들이 빠지거나 순서가
 *      틀어지지 않았는지 전체 배열을 기대값과 그대로 대조한다.
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('location-terms:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3220, BASE = `http://127.0.0.1:${PORT}`;
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const ADMIN = 92000n;
process.env.ADMIN_USER_IDS = String(ADMIN); // AdminGuard 는 ConfigService 로 읽음 — 부트스트랩 전에 세팅
const URL_LOCATION = 'https://damgil-support.notion.site/3da244f5d80e80fe980ccd951f7fdf53';

/** 배포 후 기대되는 메뉴 순서 — 기존 6개 + location_terms(privacy_policy 뒤). */
const EXPECTED_KEYS = ['feedback', 'guide', 'terms', 'privacy_policy', 'location_terms', 'logout', 'withdrawal'];

async function main() {
  await prisma.user.upsert({
    where: { id: ADMIN },
    create: { id: ADMIN, email: `loc-${ADMIN}@test.local`, nickname: '위치약관검증' },
    update: { deletedAt: null, status: 'active', nickname: '위치약관검증', isTest: false },
  });
  await prisma.serviceDocument.deleteMany({ where: { version: { startsWith: '9.9' } } });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const tok = 'Bearer ' + jwt.sign({ sub: String(ADMIN) }, process.env.JWT_SECRET!, { expiresIn: '15m' });
  const get = async (u: string) => {
    const r = await fetch(BASE + u);
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };

  // ── ① enum 값이 실제로 존재하는지(마이그레이션 적용 확인) ──
  const labels = await prisma.$queryRawUnsafe<{ labels: string }[]>(
    `SELECT string_agg(enumlabel, ',' ORDER BY enumsortorder) AS labels
       FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'ServiceDocumentType'`,
  );
  check('① enum 에 location_terms 가 추가됐다', (labels[0]?.labels ?? '').includes('location_terms'),
    `labels=${labels[0]?.labels}`);

  // ── ② 메뉴 전체 순서 — 기존 6개 무변경 + location_terms 위치 ──
  const before = await get('/api/v1/settings');
  check('② GET /settings — 200', before.status === 200, `status=${before.status}`);
  const keys = (before.json?.menu ?? []).map((m: any) => m.key);
  check('② 메뉴 배열이 기대 순서와 완전일치(기존 6개 무변경 + 신규 1개)',
    JSON.stringify(keys) === JSON.stringify(EXPECTED_KEYS), `actual=${keys.join('→')}`);
  check('② location_terms 가 privacy_policy 바로 뒤다',
    keys.indexOf('location_terms') === keys.indexOf('privacy_policy') + 1,
    `privacy=${keys.indexOf('privacy_policy')} location=${keys.indexOf('location_terms')}`);
  check('② 문서 항목만 추린 순서 = guide→terms→privacy_policy→location_terms',
    JSON.stringify((before.json?.menu ?? []).filter((m: any) => m.documentType).map((m: any) => m.documentType))
      === JSON.stringify(['guide', 'terms', 'privacy_policy', 'location_terms']));

  // ── ③ 미게시 상태에서는 version/url 이 null (문서 항목 계약) ──
  const locBefore = (before.json?.menu ?? []).find((m: any) => m.key === 'location_terms');
  check('③ 미게시 상태 — documentType 은 있고 version/url 은 null',
    locBefore?.documentType === 'location_terms' && locBefore?.version === null && locBefore?.url === null,
    `${JSON.stringify(locBefore)}`);

  // ── ④ admin POST 로 URL 등록이 되는지(enum 값 사용) ──
  const pub = await fetch(`${BASE}/api/v1/settings/documents`, {
    method: 'POST',
    headers: { Authorization: tok, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      documentType: 'location_terms',
      version: '9.9-verify',
      url: URL_LOCATION,
      effectiveAt: new Date().toISOString(),
    }),
  });
  check('④ POST /settings/documents — location_terms 게시 201', pub.status === 201, `status=${pub.status}`);

  const after = await get('/api/v1/settings');
  const locAfter = (after.json?.menu ?? []).find((m: any) => m.key === 'location_terms');
  check('④ 게시 후 — url 이 응답에 실린다', locAfter?.url === URL_LOCATION, `url=${locAfter?.url}`);
  check('④ 게시 후에도 메뉴 순서 불변', JSON.stringify((after.json?.menu ?? []).map((m: any) => m.key)) === JSON.stringify(EXPECTED_KEYS));

  // ── ⑤ 단건 조회 라우트도 새 타입을 받는지(ParseEnumPipe) ──
  const single = await get('/api/v1/settings/documents/location_terms');
  check('⑤ GET /settings/documents/location_terms — 200', single.status === 200, `status=${single.status}`);
  check('⑤ 단건 조회 url 일치', single.json?.url === URL_LOCATION);

  // ── ⑥ 다른 문서 타입은 영향 없음(무회귀) ──
  const gd = (after.json?.menu ?? []).find((m: any) => m.key === 'guide');
  check('⑥ guide 항목 무회귀(documentType 유지)', gd?.documentType === 'guide');
  check('⑥ 라벨 필드는 여전히 없다(서버는 key 만 준다)',
    !Object.prototype.hasOwnProperty.call(gd ?? {}, 'title') && !Object.prototype.hasOwnProperty.call(gd ?? {}, 'label'),
    `keys=${Object.keys(gd ?? {}).join(',')}`);

  await app.close();
  await prisma.serviceDocument.deleteMany({ where: { version: { startsWith: '9.9' } } });
  await prisma.user.deleteMany({ where: { id: ADMIN } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
