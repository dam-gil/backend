/**
 * 공개(비인증) 응답 계약 검증 — punch-list #6.
 *
 * 블랙리스트("이 필드는 없어야 한다")가 아니라 **키 집합 완전일치**로 검사한다.
 * 감사 때 블랙리스트 스캐너가 clientKey·isExcluded·isManuallyEdited·confirmedPlaceContentId
 * 4개를 놓쳤기 때문이다 — 빼야 할 것을 나열하는 방식은 새 컬럼이 생기면 자동으로 뚫린다.
 * 여기서는 "나와야 하는 키"를 못 박아서, Trip/TripItem 에 컬럼이 추가돼 응답에 새어 나오면
 * "예상 밖 키" 로 즉시 실패한다.
 */
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import {
  PUBLIC_DAILY_COURSE_SELECT,
  PUBLIC_TRIP_ITEM_SELECT,
  PUBLIC_TRIP_SELECT,
} from '../src/modules/trips/public-trip.serialization';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3201, BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

/** 공개 목록/상세에 나와야 하는 키(정본). 여기 없는 키가 나오면 누출로 간주한다. */
const TRIP_KEYS = [
  'id', 'userId', 'authorNickname', 'title', 'startedAt', 'endedAt', 'areaCode',
  'publishedAt', 'likeCount', 'commentCount', 'startDate', 'endDate',
  'coverTitleFont', 'coverStickerLayout', 'coverUrl',
  // 표지 꾸미기 스냅샷(2026-09-16 추가). 화이트리스트에 안 적혀 있어서 "예상 밖 키" 로 계속 실패했고,
  // 그 소음이 진짜 누출을 가릴 뻔했다 — 정본에 반영한다.
  'renderedCoverUrl',
].sort();
const DETAIL_EXTRA = ['items', 'regionIds', 'editorDays'];
const ITEM_KEYS = [
  'id', 'kind', 'capturedAt', 'lat', 'lng', 'note', 'placeContentId', 'order',
  'mediaId', 'mediaUrl', 'thumbUrl',
  // 2026-09-19 — 공개 뷰어에게 장소명을 보여주기 위해 추가. confirmedPlaceContentId 는 **넣지 않는다**
  // (아래 내부 필드 차단 목록에 있는 편집 상태다) — placeContentId 를 확정본으로 채워 내보낸다.
  'placeName',
  // 2026-09-20 — 일자 그룹. 뷰어에겐 소유자 전용 /trips/:id/daily-course 가 404 라 일자를 알 길이 없었다.
  'dayNumber', 'visitOrder',
].sort();

/** 절대 나오면 안 되는 내부 필드(키 집합 검사와 별개로 이름을 콕 집어 한 번 더 본다). */
const MUST_NOT_APPEAR = [
  'clientKey', 'isExcluded', 'isDeleted', 'deletedAt', 'isManuallyEdited',
  'confirmedPlaceContentId', 'visibility', 'status', 'createdAt', 'updatedAt',
  'coverMediaId', 'tripId',
];

function diffKeys(actual: string[], expected: string[]) {
  const extra = actual.filter((k) => !expected.includes(k));
  const missing = expected.filter((k) => !actual.includes(k));
  return { extra, missing };
}

async function main() {
  const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL + '&pgbouncer=true' });
  const U = 90900n;
  await prisma.user.upsert({
    where: { id: U },
    create: { id: U, email: 'public-contract@test.local', nickname: '공개계약검증' },
    update: { deletedAt: null, status: 'active', nickname: '공개계약검증' },
  });
  await prisma.trip.deleteMany({ where: { userId: U } });

  const pub = await prisma.trip.create({
    data: { userId: U, title: '공개계약 검증여행', status: 'completed', visibility: 'public', publishedAt: new Date(), areaCode: 32 },
  });
  // clientKey 는 예전에 공개 응답으로 새던 필드 — 값을 넣어 두고 안 나오는지 본다.
  await prisma.tripItem.create({
    data: { tripId: pub.id, kind: 'photo', capturedAt: new Date(), order: 1, clientKey: 'SECRET-IDEMPOTENCY-KEY', note: '메모' },
  });
  const priv = await prisma.trip.create({
    data: { userId: U, title: '비공개', status: 'completed', visibility: 'private' },
  });
  const del = await prisma.trip.create({
    data: { userId: U, title: '삭제됨', status: 'completed', visibility: 'public', isDeleted: true, deletedAt: new Date() },
  });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  // ── 1) 목록 키 집합 ──────────────────────────────────────────────
  // punch-list #1 이후 공개 목록은 표준 페이지네이션 래퍼 { items, page, pageSize, hasNext } 다.
  const listRes: any = await (await fetch(`${BASE}/api/v1/public/trips?page=1&pageSize=50`)).json();
  const list: any[] = listRes.items ?? [];
  check('공개 목록이 표준 페이지네이션 래퍼로 온다', Array.isArray(listRes.items) && typeof listRes.page === 'number' && typeof listRes.pageSize === 'number' && typeof listRes.hasNext === 'boolean',
    `keys=${Object.keys(listRes).join(',')}`);
  const mine = list.find((t) => t.id === pub.id.toString());
  check('공개 목록에 대상 여행이 나온다', !!mine, `총 ${list.length}건`);
  if (mine) {
    const { extra, missing } = diffKeys(Object.keys(mine).sort(), TRIP_KEYS);
    check('목록 항목 키 집합이 화이트리스트와 완전일치', extra.length === 0 && missing.length === 0,
      `예상밖=${extra.join(',') || '없음'} 누락=${missing.join(',') || '없음'}`);
    check('목록에 작성자 닉네임이 실려온다', mine.authorNickname === '공개계약검증', `authorNickname=${mine.authorNickname}`);
  }
  await sleep(550);

  // ── 2) 상세 키 집합 + items ──────────────────────────────────────
  const detail: any = await (await fetch(`${BASE}/api/v1/public/trips/${pub.id}`)).json();
  const { extra: dExtra, missing: dMissing } = diffKeys(Object.keys(detail).sort(), [...TRIP_KEYS, ...DETAIL_EXTRA].sort());
  check('상세 키 집합이 화이트리스트와 완전일치', dExtra.length === 0 && dMissing.length === 0,
    `예상밖=${dExtra.join(',') || '없음'} 누락=${dMissing.join(',') || '없음'}`);

  const item = detail.items?.[0];
  check('상세에 기록(items)이 있다', !!item, `items=${detail.items?.length}`);
  if (item) {
    const { extra: iExtra, missing: iMissing } = diffKeys(Object.keys(item).sort(), ITEM_KEYS);
    check('items 키 집합이 화이트리스트와 완전일치', iExtra.length === 0 && iMissing.length === 0,
      `예상밖=${iExtra.join(',') || '없음'} 누락=${iMissing.join(',') || '없음'}`);
  }
  await sleep(550);

  // ── 3) 내부 필드가 응답 본문 어디에도 문자열로조차 없어야 한다 ──────
  const raw = JSON.stringify(detail) + JSON.stringify(listRes);
  const leaked = MUST_NOT_APPEAR.filter((f) => new RegExp(`"${f}"\\s*:`).test(raw));
  check('내부 전용 필드가 공개 응답 어디에도 없다', leaked.length === 0, `발견=${leaked.join(',') || '없음'}`);
  check('클라이언트 멱등키(clientKey) 값 자체가 안 새어나간다', !raw.includes('SECRET-IDEMPOTENCY-KEY'));

  // ── 4) 기능 무회귀 — 비공개·삭제 차단, 페이지네이션 ────────────────
  const privRes = await fetch(`${BASE}/api/v1/public/trips/${priv.id}`);
  check('비공개 여행은 404(존재 노출 안 함)', privRes.status === 404, `status=${privRes.status}`);
  await sleep(550);
  const delRes = await fetch(`${BASE}/api/v1/public/trips/${del.id}`);
  check('삭제된 여행은 404', delRes.status === 404, `status=${delRes.status}`);
  await sleep(550);
  const ids = list.map((t) => t.id);
  check('목록에 비공개·삭제 여행이 섞이지 않는다',
    !ids.includes(priv.id.toString()) && !ids.includes(del.id.toString()));

  const page1: any = await (await fetch(`${BASE}/api/v1/public/trips?page=1&pageSize=1`)).json();
  await sleep(550);
  const page2: any = await (await fetch(`${BASE}/api/v1/public/trips?page=2&pageSize=1`)).json();
  check('page/pageSize 페이지네이션이 동작한다',
    page1.items?.length === 1 && (page2.items?.length ?? 0) <= 1 && page1.items?.[0]?.id !== page2.items?.[0]?.id,
    `p1=${page1.items?.[0]?.id} p2=${page2.items?.[0]?.id}`);

  // ── 5) select 상수와 응답 계약이 어긋나지 않는지(설계 정합) ─────────
  // 표지 두 종류(coverMediaId·renderedCoverMediaId)는 presigned URL 을 만들려고 조회만 하고 응답에는
  // id 를 싣지 않는다 — 그래서 TRIP_KEYS 에 없는 게 정상이다(의도된 예외 2개).
  const COVER_ID_EXCEPTIONS = ['coverMediaId', 'renderedCoverMediaId'];
  const selKeys = Object.keys(PUBLIC_TRIP_SELECT);
  check('PUBLIC_TRIP_SELECT 는 응답에 필요한 것만 조회한다(표지 id 2개는 URL 생성용 예외)',
    selKeys.every((k) => TRIP_KEYS.includes(k) || COVER_ID_EXCEPTIONS.includes(k)),
    `select=${selKeys.length}개`);
  check('PUBLIC_TRIP_ITEM_SELECT 에 내부 필드가 없다',
    !Object.keys(PUBLIC_TRIP_ITEM_SELECT).some((k) => MUST_NOT_APPEAR.includes(k)),
    `select=${Object.keys(PUBLIC_TRIP_ITEM_SELECT).join(',')}`);
  // 2026-09-20 — 공개 일자별 코스도 같은 가드를 받는다. 소유자용 DailyCourseService.get() 은 select 가
  // 없어 전 컬럼을 반환하므로, 공개 경로가 그걸 재사용하면 tripId·createdAt·updatedAt 이 새어 나간다.
  check('PUBLIC_DAILY_COURSE_SELECT 에 내부 필드가 없다',
    !Object.keys(PUBLIC_DAILY_COURSE_SELECT).some((k) => MUST_NOT_APPEAR.includes(k)),
    `select=${Object.keys(PUBLIC_DAILY_COURSE_SELECT).join(',')}`);

  await app.close();
  await prisma.tripItem.deleteMany({ where: { tripId: pub.id } });
  await prisma.trip.deleteMany({ where: { userId: U } });
  await prisma.user.deleteMany({ where: { id: U } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
