/**
 * 공개 일자별 코스 + 공개 item 일자 검증 — 2026-09-20.
 *
 * 증상(운영 로그 실측): 앱에서 **남의 다이어리** 상세를 열면 모든 기록이 1일차로 뭉치고
 * "일자별 경로 없음" 이 떴다. 앱은 `GET /trips/{id}/daily-course` 를 부르는데 그건 소유자 전용이라
 * 남의 다이어리면 404 이고, 공개 상세 item 에는 `dayNumber` 가 아예 없었다 — 뷰어가 일자를 알 방법이
 * 서버 어디에도 없었다.
 *
 * ⚠️ 이 스크립트의 핵심 검사 3종:
 *   ① **누출 차단** — 공개 코스 행의 키 집합 완전일치 + 본문 전체 문자열 스캔. 소유자용
 *      `DailyCourseService.get()` 은 select 가 없어 전 컬럼을 준다. 공개가 그걸 재사용하면
 *      `tripId`·`createdAt`·`updatedAt`·코스 PK 가 그대로 샌다(2026-09-01 감사 사고와 같은 계열).
 *   ② **null 대조군** — 위치 미확정 기록·startDate 없는 다이어리는 일자가 없는 게 정상이다.
 *      "항상 값이 채워진다" 로 통과하면 추측으로 1일차를 박는 회귀를 못 잡는다.
 *   ③ **게이트 일치** — 상세(`/public/trips/:id`)와 코스가 **같은 판정**이어야 한다. 한쪽만
 *      404 면 "상세는 안 보이는데 코스로 장소·좌표는 새는" 구멍이 된다.
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('public-daily-course:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3223, BASE = `http://127.0.0.1:${PORT}`;
// BURST_LIMIT=5회/2초 — 검사가 연달아 호출하면 429 가 섞인다. 429 는 "404 처럼 보이는" 게 아니라
// 게이트 판정을 통째로 무의미하게 만들어서(아래 noThrottle 가드 참고) 호출 사이에 간격을 둔다.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

/** 공개 코스 행에 나와야 하는 키(정본). 하나라도 더 나오면 누출로 본다. */
const COURSE_KEYS = ['dayNumber', 'visitOrder', 'tripItemId', 'placeContentId', 'placeNameSnapshot', 'lat', 'lng'].sort();
/** 코스 응답 어디에도 이름조차 나오면 안 되는 내부 컬럼. */
const COURSE_MUST_NOT_APPEAR = ['id', 'tripId', 'createdAt', 'updatedAt'];

const OWNER = 92300n;   // 다이어리 작성자
const BLOCKER = 92301n; // OWNER 를 차단한 뷰어
const P1 = 'pdc-place-1', P2 = 'pdc-place-2', P3 = 'pdc-place-3';

async function cleanup() {
  const tripIds = (await prisma.trip.findMany({ where: { userId: { in: [OWNER, BLOCKER] } }, select: { id: true } })).map((t) => t.id);
  if (tripIds.length) {
    await prisma.tripDailyCourse.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripRegion.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.tripItem.deleteMany({ where: { tripId: { in: tripIds } } });
  }
  await prisma.trip.deleteMany({ where: { userId: { in: [OWNER, BLOCKER] } } });
  await prisma.block.deleteMany({ where: { OR: [{ blockerId: BLOCKER }, { blockedId: OWNER }] } });
  await prisma.placeCache.deleteMany({ where: { contentId: { in: [P1, P2, P3] } } });
}

/** 기록 + (장소가 있으면) 코스 행을 만든다. 코스는 recompute 와 같은 규칙으로 직접 넣는다. */
async function addItem(
  tripId: bigint,
  order: number,
  capturedAt: string,
  place: { contentId: string; title: string } | null,
  day: { dayNumber: number; visitOrder: number } | null,
) {
  const item = await prisma.tripItem.create({
    data: {
      tripId, kind: 'photo', capturedAt: new Date(capturedAt), order,
      ...(place ? { confirmedPlaceContentId: place.contentId } : {}),
    },
  });
  if (place && day) {
    await prisma.tripDailyCourse.create({
      data: {
        tripId, dayNumber: day.dayNumber, tripItemId: item.id,
        placeContentId: place.contentId, placeNameSnapshot: place.title,
        visitOrder: day.visitOrder, lat: 33.5, lng: 126.53,
      },
    });
  }
  return item;
}

async function main() {
  for (const [id, nick] of [[OWNER, '코스검증작성자'], [BLOCKER, '코스검증차단자']] as const) {
    await prisma.user.upsert({
      where: { id },
      create: { id, email: `pdc-${id}@test.local`, nickname: nick },
      update: { deletedAt: null, status: 'active', nickname: nick, isTest: false },
    });
  }
  await cleanup();

  const mkPlace = (contentId: string, title: string) =>
    prisma.placeCache.create({
      data: { contentId, source: 'kakao', contentTypeId: null, title, addr1: '제주특별자치도 제주시 테스트로 1', lat: 33.5, lng: 126.53, placeType: 'cafe', regionId: 3900 },
    });
  await mkPlace(P1, '1일차첫집');
  await mkPlace(P2, '1일차둘째집');
  await mkPlace(P3, '2일차카페');

  const published = (title: string, extra: Record<string, unknown> = {}) => ({
    userId: OWNER, title, status: 'completed' as const, visibility: 'public' as const,
    startDate: new Date('2026-09-07'), publishedAt: new Date(), ...extra,
  });

  // ── 본 다이어리 — 1일차 2곳 / 2일차 1곳 + 위치 미확정 1건(대조군) ──
  const trip = await prisma.trip.create({ data: published('공개코스 검증') });
  const iA = await addItem(trip.id, 1, '2026-09-07T03:00:00Z', { contentId: P1, title: '1일차첫집' }, { dayNumber: 1, visitOrder: 1 });
  const iB = await addItem(trip.id, 2, '2026-09-07T05:00:00Z', { contentId: P2, title: '1일차둘째집' }, { dayNumber: 1, visitOrder: 2 });
  const iC = await addItem(trip.id, 3, '2026-09-08T01:00:00Z', { contentId: P3, title: '2일차카페' }, { dayNumber: 2, visitOrder: 1 });
  const iNo = await addItem(trip.id, 4, '2026-09-08T04:00:00Z', null, null); // 위치 미확정 → 코스 없음

  // ── 대조군 다이어리들 ──
  const noStart = await prisma.trip.create({ data: published('startDate 없음', { startDate: null }) });
  await addItem(noStart.id, 1, '2026-09-07T03:00:00Z', { contentId: P1, title: '1일차첫집' }, null);

  const priv = await prisma.trip.create({ data: published('비공개', { visibility: 'private' }) });
  await addItem(priv.id, 1, '2026-09-07T03:00:00Z', { contentId: P1, title: '1일차첫집' }, { dayNumber: 1, visitOrder: 1 });

  // ⚠️ status 만 draft — publishedAt 은 있다. PUBLIC_DIARY_FILTER 에서 status 를 빠뜨렸던 사고 재현용.
  const draft = await prisma.trip.create({ data: published('초안', { status: 'editing' }) });
  await addItem(draft.id, 1, '2026-09-07T03:00:00Z', { contentId: P1, title: '1일차첫집' }, { dayNumber: 1, visitOrder: 1 });

  const hidden = await prisma.trip.create({ data: published('운영자 숨김', { hiddenAt: new Date() }) });
  await addItem(hidden.id, 1, '2026-09-07T03:00:00Z', { contentId: P1, title: '1일차첫집' }, { dayNumber: 1, visitOrder: 1 });

  await prisma.block.create({ data: { blockerId: BLOCKER, blockedId: OWNER } });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  const token = (sub: bigint) => 'Bearer ' + jwt.sign({ sub: String(sub) }, process.env.JWT_SECRET!, { expiresIn: '15m' });
  const get = async (u: string, auth?: bigint) => {
    await sleep(450); // 스로틀 회피 — 이걸 빼면 429 가 섞여 아래 검사들이 조용히 무의미해진다
    const r = await fetch(BASE + u, auth ? { headers: { Authorization: token(auth) } } : undefined);
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const courseUrl = (id: bigint, q = '') => `/api/v1/public/trips/${id}/daily-course${q}`;

  // ── 1~3) 공개 item 의 dayNumber / visitOrder ────────────────────────
  const detail = await get(`/api/v1/public/trips/${trip.id}`);
  const byId = new Map((detail.json?.items ?? []).map((x: any) => [String(x.id), x]));
  const A = byId.get(iA.id.toString()) as any;
  const B = byId.get(iB.id.toString()) as any;
  const C = byId.get(iC.id.toString()) as any;
  const NO = byId.get(iNo.id.toString()) as any;

  check('1. ★ 공개 item 에 dayNumber 가 실린다 — A=1 B=1 C=2',
    A?.dayNumber === 1 && B?.dayNumber === 1 && C?.dayNumber === 2,
    `A=${A?.dayNumber} B=${B?.dayNumber} C=${C?.dayNumber}`);
  check('1. visitOrder 도 함께 온다 — A=1 B=2 C=1',
    A?.visitOrder === 1 && B?.visitOrder === 2 && C?.visitOrder === 1,
    `A=${A?.visitOrder} B=${B?.visitOrder} C=${C?.visitOrder}`);
  check('2. ★ 위치 미확정 기록은 dayNumber·visitOrder 가 null(추측 안 함)',
    NO?.dayNumber === null && NO?.visitOrder === null,
    `dayNumber=${NO?.dayNumber} visitOrder=${NO?.visitOrder}`);

  const noStartDetail = await get(`/api/v1/public/trips/${noStart.id}`);
  check('3. ★ startDate 없는 다이어리는 전 기록이 null(코스 자체가 안 만들어진다)',
    (noStartDetail.json?.items ?? []).every((i: any) => i.dayNumber === null && i.visitOrder === null),
    `items=${noStartDetail.json?.items?.length}`);

  // ── 4~7) 공개 일자별 코스 ──────────────────────────────────────────
  const course = await get(courseUrl(trip.id));
  check('4. ★ 비인증 공개 일자별 코스 — 200 & {1: 2건, 2: 1건}',
    course.status === 200 && course.json?.['1']?.length === 2 && course.json?.['2']?.length === 1,
    `status=${course.status} keys=${Object.keys(course.json ?? {}).join(',')} ` +
    `1=${course.json?.['1']?.length} 2=${course.json?.['2']?.length}`);

  const row = course.json?.['1']?.[0];
  const rowKeys = Object.keys(row ?? {}).sort();
  const extra = rowKeys.filter((k) => !COURSE_KEYS.includes(k));
  const missing = COURSE_KEYS.filter((k) => !rowKeys.includes(k));
  check('5. ★ 코스 행 키 집합이 화이트리스트와 완전일치(누출 차단)',
    extra.length === 0 && missing.length === 0,
    `예상밖=${extra.join(',') || '없음'} 누락=${missing.join(',') || '없음'}`);
  check('5. 코스 행 내용이 맞다(장소명·조인키·좌표)',
    row?.placeNameSnapshot === '1일차첫집' && row?.tripItemId === iA.id.toString() &&
    row?.placeContentId === P1 && row?.lat === 33.5,
    `place=${row?.placeNameSnapshot} tripItemId=${row?.tripItemId} placeContentId=${row?.placeContentId}`);

  const rawCourse = JSON.stringify(course.json);
  const leaked = COURSE_MUST_NOT_APPEAR.filter((f) => new RegExp(`"${f}"\\s*:`).test(rawCourse));
  check('6. ★ 내부 컬럼이 코스 응답 어디에도 없다(id·tripId·createdAt·updatedAt)',
    leaked.length === 0, `발견=${leaked.join(',') || '없음'}`);

  const day2 = await get(courseUrl(trip.id, '?day=2'));
  check('7. ?day=2 면 2일차 키 하나만 온다(소유자 라우트 파리티)',
    day2.status === 200 && Object.keys(day2.json ?? {}).join(',') === '2' && day2.json?.['2']?.length === 1,
    `keys=${Object.keys(day2.json ?? {}).join(',')}`);

  // ── 8~12) 게이트 ──────────────────────────────────────────────────
  const gate = async (label: string, id: bigint, viewer?: bigint) => {
    const d = await get(`/api/v1/public/trips/${id}`, viewer);
    const c = await get(courseUrl(id), viewer);
    return { label, detail: d.status, course: c.status };
  };
  const g8 = await gate('비공개', priv.id);
  check('8. ★ 비공개 다이어리의 코스는 404', g8.course === 404, `course=${g8.course}`);
  const g9 = await gate('초안(status=editing, publishedAt 있음)', draft.id);
  check('9. ★ 초안 다이어리의 코스는 404(status 를 빠뜨리면 여기서 200 이 된다)',
    g9.course === 404, `course=${g9.course}`);
  const g10 = await gate('운영자 숨김', hidden.id);
  check('10. ★ 운영자 숨김 다이어리의 코스는 404', g10.course === 404, `course=${g10.course}`);

  const g11a = await gate('차단 뷰어', trip.id, BLOCKER);
  check('11. ★ 차단한 작성자의 코스는 404(토큰 있을 때)', g11a.course === 404, `course=${g11a.course}`);
  const g11b = await gate('익명', trip.id);
  check('11. 익명(토큰 없음)에는 그대로 200 — 비인증 계약 유지',
    g11b.course === 200, `course=${g11b.course}`);

  // ⚠️ 429 가 섞이면 detail===course 가 "둘 다 429" 로 통과해버린다 — 게이트를 전혀 안 본 셈이라
  // 여기서 먼저 막는다(첫 실행에서 실제로 429/429 헛통과가 났다).
  const gates = [g8, g9, g10, g11a, g11b];
  check('12. 게이트 검사가 스로틀(429)에 오염되지 않았다',
    gates.every((g) => g.detail !== 429 && g.course !== 429),
    gates.map((g) => `${g.label}:${g.detail}/${g.course}`).join(' '));
  check('12. ★ 상세와 코스의 게이트 판정이 모든 대조군에서 일치한다',
    gates.every((g) => g.detail === g.course),
    gates.map((g) => `${g.label}:${g.detail}/${g.course}`).join(' '));

  // ── 13~14) 소유자 경로 무회귀 ──────────────────────────────────────
  const ownerCourse = await get(`/api/v1/trips/${trip.id}/daily-course`, OWNER);
  const oRow = ownerCourse.json?.['1']?.[0];
  check('13. 소유자 daily-course 는 그대로 전 컬럼(id·tripId·createdAt 포함) — 계약 불변',
    ownerCourse.status === 200 && oRow?.id != null && oRow?.tripId != null && oRow?.createdAt != null,
    `status=${ownerCourse.status} keys=${Object.keys(oRow ?? {}).length}개`);
  check('13. 소유자 코스 그룹핑도 그대로 {1: 2건, 2: 1건}',
    ownerCourse.json?.['1']?.length === 2 && ownerCourse.json?.['2']?.length === 1);

  const ownerTimeline = await get(`/api/v1/trips/${trip.id}`, OWNER);
  const oItems = new Map((ownerTimeline.json?.items ?? []).map((x: any) => [String(x.id), x]));
  const oA = oItems.get(iA.id.toString()) as any;
  const oNo = oItems.get(iNo.id.toString()) as any;
  check('14. 소유자 timeline 의 dayNumber 무회귀(헬퍼 추출 후에도 동일)',
    oA?.dayNumber === 1 && oA?.visitOrder === 1 && oNo?.dayNumber === null,
    `A=${oA?.dayNumber}/${oA?.visitOrder} 미확정=${oNo?.dayNumber}`);

  await app.close();
  await cleanup();
  await prisma.user.deleteMany({ where: { id: { in: [OWNER, BLOCKER] } } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
