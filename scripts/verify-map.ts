/**
 * 지도(MAP) P1 검증(2026-08-30) — MAP-BE-001/002/004/005/006/007/009/014/015 완료조건을 실 Nest
 * HTTP 서버(main.ts 와 동일 부트스트랩)로 확인한다(재구현 아님).
 *
 * 데이터는 place_cache 에 직접 시드한다 — 숙박(32)·무좌표처럼 TourAPI 실호출로는 원하는 조합을
 * 만들 수 없는 경계 케이스를 결정적으로 만들어야 하기 때문(검색 경로만 실 TourAPI 를 탄다).
 * ⚠️ TourAPI 쿼터(900/일) 절약을 위해 검색은 1회만 호출한다.
 *
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run map:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('map:verify');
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

const PORT = 3190;
const BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}` });

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** ExternalApiDailyStat.date 는 서버 로컬 기준 YYYYMMDD 문자열(모델 주석 참고). */
function kstYmd(): string {
  return new Date().toISOString().slice(0, 10).replace(/-/g, '');
}

function tokenFor(userId: number) {
  return jwt.sign({ sub: String(userId) }, process.env.JWT_SECRET!, { expiresIn: '10m' });
}

async function hit(path: string, opts: { token?: string; method?: string; body?: any } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, { method: opts.method ?? 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-json */
  }
  return { status: res.status, json };
}

// 시드 장소 — contentTypeId 로 카테고리가 결정된다(12=ATTRACTION, 14=CULTURE, 39=FOOD, 32=ACCOMMODATION)
const P_ATTRACTION = 'map-verify-attraction';
const P_CULTURE = 'map-verify-culture';
const P_FOOD = 'map-verify-food';
const P_LODGING = 'map-verify-lodging';
const P_NOCOORD = 'map-verify-nocoord';
const P_UNCACHED = 'map-verify-uncached'; // 찜은 했지만 place_cache 에 없음
const P_ONLY_OTHER = 'map-verify-only-other'; // OTHER 만 찜(소유권 검증용)

async function main() {
  const USER = 90400;
  const OTHER = 90401;
  const token = tokenFor(USER);

  // ── 정리 + 시드 ──
  for (const id of [USER, OTHER]) {
    await prisma.savedPlace.deleteMany({ where: { userId: BigInt(id) } });
    await prisma.behaviorLog.deleteMany({ where: { userId: BigInt(id) } });
    await prisma.user.upsert({
      where: { id: BigInt(id) },
      create: { id: BigInt(id), email: `map-verify-${id}@test.local`, nickname: `지도검증${id}`, isTest: true },
      update: { deletedAt: null, status: 'active' },
    });
  }
  const seedIds = [P_ATTRACTION, P_CULTURE, P_FOOD, P_LODGING, P_NOCOORD, P_ONLY_OTHER];
  await prisma.placeCache.deleteMany({ where: { contentId: { in: seedIds } } });
  await prisma.placeCache.createMany({
    data: [
      { contentId: P_ATTRACTION, source: 'tour', contentTypeId: '12', title: '검증 관광지', addr1: '서울시', lat: 37.5, lng: 127.0, placeType: 'attraction', regionId: 100 },
      { contentId: P_CULTURE, source: 'tour', contentTypeId: '14', title: '검증 문화시설', addr1: '서울시', lat: 37.51, lng: 127.01, placeType: 'culture' },
      { contentId: P_FOOD, source: 'tour', contentTypeId: '39', title: '검증 음식점', addr1: '서울시', lat: 37.52, lng: 127.02, placeType: 'food' },
      { contentId: P_LODGING, source: 'tour', contentTypeId: '32', title: '검증 숙박', addr1: '서울시', lat: 37.53, lng: 127.03, placeType: 'lodging' },
      { contentId: P_NOCOORD, source: 'tour', contentTypeId: '12', title: '검증 무좌표', addr1: '서울시', lat: null, lng: null, placeType: 'attraction' },
      { contentId: P_ONLY_OTHER, source: 'tour', contentTypeId: '12', title: '검증 타인찜', addr1: '서울시', lat: 37.54, lng: 127.04, placeType: 'attraction' },
    ],
  });

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  try {
    // ── MAP-BE-001: 찜 0건이면 빈 상태 ──
    const empty = await hit('/api/v1/map/saved-markers', { token });
    check('MAP-BE-001 찜 0건이면 빈 배열(에러 아님)', empty.status === 200 && empty.json?.total === 0 && Array.isArray(empty.json?.items), `body=${JSON.stringify(empty.json)}`);
    await sleep(450);

    // ── MAP-BE-006: 찜 등록(기존 /saves 재사용) + 이벤트 ──
    // AppThrottlerGuard BURST_LIMIT=5/2000ms — 찜을 6건 연속 등록하므로 매 요청 사이 페이싱 필수
    // (450ms 미만이면 6번째부터 429 가 나서 "멱등" 검증이 rate limit 에 가려짐)
    for (const id of [P_ATTRACTION, P_CULTURE, P_FOOD, P_LODGING, P_NOCOORD, P_UNCACHED]) {
      const r = await hit('/api/v1/saves', { method: 'POST', token, body: { contentId: id } });
      if (id === P_ATTRACTION) check('MAP-BE-006 찜 등록 201 + saved:true(기존 계약 무회귀)', r.status === 201 && r.json?.saved === true, `status=${r.status} body=${JSON.stringify(r.json)}`);
      await sleep(500);
    }
    await sleep(2100);
    const dupe = await hit('/api/v1/saves', { method: 'POST', token, body: { contentId: P_ATTRACTION } });
    const savedRows = await prisma.savedPlace.count({ where: { userId: BigInt(USER), contentId: P_ATTRACTION } });
    check('MAP-BE-006 중복 찜해도 유니크 1건(멱등)', dupe.status === 201 && savedRows === 1, `status=${dupe.status} rows=${savedRows}`);
    await sleep(450);

    // ── MAP-BE-014: PLACE_SAVE 이벤트가 카테고리/지역 축과 함께 적재 ──
    const saveEvents = await prisma.behaviorLog.findMany({ where: { userId: BigInt(USER), action: 'PLACE_SAVE' } });
    check('MAP-BE-014 PLACE_SAVE 이벤트 적재됨', saveEvents.length >= 5, `count=${saveEvents.length}`);
    const attractionEvent = saveEvents.find((e) => e.contentId === P_ATTRACTION);
    check(
      'MAP-BE-014 이벤트에 categoryCode/regionId 축 저장',
      attractionEvent?.categoryCode === 'ATTRACTION' && attractionEvent?.regionId === 100,
      `categoryCode=${attractionEvent?.categoryCode} regionId=${attractionEvent?.regionId}`,
    );
    const uncachedEvent = saveEvents.find((e) => e.contentId === P_UNCACHED);
    check(
      'MAP-BE-014 best-effort — place_cache 에 없는 장소도 찜은 성공하고 축 없이 이벤트만 남음',
      uncachedEvent != null && uncachedEvent.categoryCode === null,
      `event=${JSON.stringify(uncachedEvent && { contentId: uncachedEvent.contentId, categoryCode: uncachedEvent.categoryCode })}`,
    );
    await sleep(450);

    // ── MAP-BE-001: 마커 — 숙박·무좌표·미캐시 제외 ──
    const markers = await hit('/api/v1/map/saved-markers', { token });
    const ids: string[] = (markers.json?.items ?? []).map((i: any) => i.placeId);
    check('MAP-BE-001 찜 마커 반환(관광지·문화·음식 3건)', markers.status === 200 && markers.json?.total === 3, `total=${markers.json?.total} ids=${ids.join(',')}`);
    check('MAP-BE-001 ACCOMMODATION 제외', !ids.includes(P_LODGING), `ids=${ids.join(',')}`);
    check('MAP-BE-001 좌표 없는 장소 제외', !ids.includes(P_NOCOORD), `ids=${ids.join(',')}`);
    check('MAP-BE-001 place_cache 미확인 장소 제외', !ids.includes(P_UNCACHED), `ids=${ids.join(',')}`);
    const marker = (markers.json?.items ?? []).find((i: any) => i.placeId === P_ATTRACTION);
    check(
      'MAP-BE-001 마커 최소필드(placeId/lat/lng/categoryCode/saved)',
      marker && marker.lat === 37.5 && marker.lng === 127.0 && marker.categoryCode === 'ATTRACTION' && marker.saved === true,
      `marker=${JSON.stringify(marker)}`,
    );
    await sleep(450);

    // ── MAP-BE-004: 카테고리 필터 ──
    const onlyCulture = await hit('/api/v1/map/saved-markers?category=CULTURE', { token });
    check('MAP-BE-004 단일 카테고리 필터', onlyCulture.json?.total === 1 && onlyCulture.json.items[0].placeId === P_CULTURE, `items=${JSON.stringify(onlyCulture.json?.items?.map((i: any) => i.placeId))}`);
    const twoCats = await hit('/api/v1/map/saved-markers?category=CULTURE,FOOD', { token });
    check('MAP-BE-004 복수 카테고리(배열) 필터', twoCats.json?.total === 2, `total=${twoCats.json?.total}`);
    const lodgingReq = await hit('/api/v1/map/saved-markers?category=ACCOMMODATION', { token });
    check('MAP-BE-004 ACCOMMODATION 명시 요청은 400', lodgingReq.status === 400 && lodgingReq.json?.error?.code === 'CATEGORY_NOT_SUPPORTED', `status=${lodgingReq.status} code=${lodgingReq.json?.error?.code}`);
    const badCat = await hit('/api/v1/map/saved-markers?category=NOT_A_CATEGORY', { token });
    check('MAP-BE-004 잘못된 코드는 400', badCat.status === 400 && badCat.json?.error?.code === 'VALIDATION', `status=${badCat.status} code=${badCat.json?.error?.code}`);
    await sleep(450);

    // ── MAP-BE-005/009/015: 상세 enrich ──
    // 다이어리 수 검증용 — 완료+공개 1건, 비공개 1건, 미완료 1건, 삭제 1건(공개완료 1만 세야 함)
    const mk = async (status: 'completed' | 'editing', visibility: 'public' | 'private', isDeleted = false) => {
      const trip = await prisma.trip.create({ data: { userId: BigInt(USER), title: 'map-verify', status, visibility, isDeleted } });
      await prisma.tripItem.create({ data: { tripId: trip.id, kind: 'photo', capturedAt: new Date(), placeContentId: P_ATTRACTION, order: 1 } });
      return trip.id;
    };
    const tripIds = [await mk('completed', 'public'), await mk('completed', 'private'), await mk('editing', 'public'), await mk('completed', 'public', true)];

    const detail = await hit(`/api/v1/map/places/${P_ATTRACTION}`, { token });
    check('MAP-BE-005 상세에 saved 포함', detail.status === 200 && detail.json?.saved === true, `status=${detail.status} saved=${detail.json?.saved}`);
    check('MAP-BE-005/015 diaryCount = 공개+완료+미삭제 1건만', detail.json?.diaryCount === 1, `diaryCount=${detail.json?.diaryCount}`);
    check('MAP-BE-009 현위치 없으면 distanceKm 키 자체가 없음', !('distanceKm' in (detail.json ?? {})), `keys=${Object.keys(detail.json ?? {}).join(',')}`);
    await sleep(450);

    const detailWithLoc = await hit(`/api/v1/map/places/${P_ATTRACTION}?lat=37.6&lng=127.0`, { token });
    check(
      'MAP-BE-009 현위치 주면 distanceKm 계산(37.5→37.6 ≈ 11.1km)',
      typeof detailWithLoc.json?.distanceKm === 'number' && Math.abs(detailWithLoc.json.distanceKm - 11.1) < 0.5,
      `distanceKm=${detailWithLoc.json?.distanceKm}`,
    );
    const halfLoc = await hit(`/api/v1/map/places/${P_ATTRACTION}?lat=37.6`, { token });
    check('MAP-BE-009 lat/lng 한쪽만 주면 400', halfLoc.status === 400, `status=${halfLoc.status}`);
    await sleep(450);

    // 남의 찜은 내 상세에 안 섞임(소유권) — OTHER 만 찜한 장소로 확인(USER 는 안 찜한 P_LODGING 이
    // 아니라 별도 장소를 써야 함: P_LODGING 은 USER 도 찜해놨음)
    await hit('/api/v1/saves', { method: 'POST', token: tokenFor(OTHER), body: { contentId: P_ONLY_OTHER } });
    const otherDetail = await hit(`/api/v1/map/places/${P_ONLY_OTHER}`, { token });
    check('MAP-BE-005 saved 는 요청자 기준(남만 찜한 장소는 false)', otherDetail.json?.saved === false, `saved=${otherDetail.json?.saved}`);
    await sleep(450);

    // ── MAP-BE-007: 찜 해제 + 이벤트 ──
    const unsave = await hit(`/api/v1/saves/${P_FOOD}`, { method: 'DELETE', token });
    check('MAP-BE-007 찜 해제 200(기존 계약 무회귀)', unsave.status === 200 && unsave.json?.deleted === true, `status=${unsave.status}`);
    await sleep(300);
    const unsaveEvent = await prisma.behaviorLog.findFirst({ where: { userId: BigInt(USER), action: 'PLACE_UNSAVE', contentId: P_FOOD } });
    check('MAP-BE-014 PLACE_UNSAVE 이벤트 적재 + 카테고리 축', unsaveEvent?.categoryCode === 'FOOD', `categoryCode=${unsaveEvent?.categoryCode}`);
    const afterUnsave = await hit('/api/v1/map/saved-markers', { token });
    check('MAP-BE-007 해제 후 마커에서 사라짐', !(afterUnsave.json?.items ?? []).some((i: any) => i.placeId === P_FOOD), `ids=${(afterUnsave.json?.items ?? []).map((i: any) => i.placeId).join(',')}`);
    await sleep(450);

    // ── MAP-BE-002: 검색(실 TourAPI 1회) ──
    const search = await hit('/api/v1/map/search?q=경복궁&rows=10', { token });
    check('MAP-BE-002 지도 검색 200', search.status === 200, `status=${search.status}`);
    const sItems: any[] = search.json?.items ?? [];
    check('MAP-BE-002 결과가 지도 공통형식(placeId/lat/lng/categoryCode/saved)', sItems.length > 0 && sItems.every((i) => i.placeId && typeof i.lat === 'number' && typeof i.lng === 'number' && i.categoryCode && typeof i.saved === 'boolean'), `first=${JSON.stringify(sItems[0])}`);
    check('MAP-BE-002/004 검색 결과에 ACCOMMODATION 없음', sItems.every((i) => i.categoryCode !== 'ACCOMMODATION'), `codes=${[...new Set(sItems.map((i) => i.categoryCode))].join(',')}`);
    check('MAP-BE-002 좌표 없는 항목 없음', sItems.every((i) => Number.isFinite(i.lat) && Number.isFinite(i.lng)));
    await sleep(450);

    // ── MAP-BE-014: 지도 조회 액션들도 적재됐는지 ──
    const actions = await prisma.behaviorLog.groupBy({ by: ['action'], where: { userId: BigInt(USER) }, _count: { _all: true } });
    const actionSet = new Set(actions.map((a) => a.action));
    check(
      'MAP-BE-014 지도 액션(MAP_ENTER/MAP_SEARCH/PLACE_DETAIL_VIEW) 적재',
      actionSet.has('MAP_ENTER') && actionSet.has('MAP_SEARCH') && actionSet.has('PLACE_DETAIL_VIEW'),
      `actions=${[...actionSet].join(',')}`,
    );

    // ── MAP-BE-003: bbox 영역 조회 ──
    // 시드 좌표는 lat 37.5~37.54 / lng 127.0~127.04 에 몰려 있고, 숙박(37.53)·무좌표도 그 안에 있다.
    // ⚠️ 로컬 place_cache 에는 앞선 검증들이 write-through 한 실제 서울 장소(경복궁 등)가 이미
    // 들어있다 — 그래서 "총 몇 건"으로 단언하지 않고, **시드한 장소가 규칙대로 포함/제외됐는지**로
    // 검증한다(실데이터 유무와 무관하게 결정적).
    const BBOX_ALL = 'swLat=37.4&swLng=126.9&neLat=37.6&neLng=127.1'; // 시드 전체 포함
    const bboxAll = await hit(`/api/v1/map/places?${BBOX_ALL}&limit=200`, { token });
    const bIds: string[] = (bboxAll.json?.items ?? []).map((i: any) => i.placeId);
    check('MAP-BE-003 bbox 조회 200', bboxAll.status === 200, `status=${bboxAll.status}`);
    check(
      'MAP-BE-003 영역 안 시드 장소 포함(관광지·문화·음식·타인찜)',
      [P_ATTRACTION, P_CULTURE, P_FOOD, P_ONLY_OTHER].every((id) => bIds.includes(id)),
      `ids=${bIds.filter((i) => i.startsWith('map-verify')).join(',')}`,
    );
    check(
      'MAP-BE-003 숙박·무좌표는 영역 안이어도 제외',
      !bIds.includes(P_LODGING) && !bIds.includes(P_NOCOORD),
      `lodging포함=${bIds.includes(P_LODGING)} nocoord포함=${bIds.includes(P_NOCOORD)}`,
    );
    check('MAP-BE-003 동일 placeId 중복 없음', bIds.length === new Set(bIds).size, `len=${bIds.length} uniq=${new Set(bIds).size}`);
    check(
      'MAP-BE-003 커버리지·ACTIVE 한계가 응답에 정직하게 노출됨',
      bboxAll.json?.source === 'place_cache' && bboxAll.json?.coverage === 'partial' && bboxAll.json?.activeFilter === false,
      `source=${bboxAll.json?.source} coverage=${bboxAll.json?.coverage} activeFilter=${bboxAll.json?.activeFilter}`,
    );
    check('MAP-BE-003 마커와 동일한 공통형식(placeId/lat/lng/categoryCode/saved)', bIds.length > 0 && (bboxAll.json.items ?? []).every((i: any) => i.placeId && typeof i.lat === 'number' && typeof i.lng === 'number' && i.categoryCode && typeof i.saved === 'boolean'), `first=${JSON.stringify(bboxAll.json?.items?.[0])}`);
    await sleep(450);

    // 카테고리 필터가 bbox 에도 적용(P1 로직 재사용)
    const bboxCulture = await hit(`/api/v1/map/places?${BBOX_ALL}&category=CULTURE&limit=200`, { token });
    const cIds: string[] = (bboxCulture.json?.items ?? []).map((i: any) => i.placeId);
    check(
      'MAP-BE-003/004 bbox + 카테고리 필터(CULTURE 만, 다른 시드 카테고리는 빠짐)',
      cIds.includes(P_CULTURE) && !cIds.includes(P_ATTRACTION) && !cIds.includes(P_FOOD),
      `seedIds=${cIds.filter((i) => i.startsWith('map-verify')).join(',')}`,
    );
    check(
      'MAP-BE-003/004 필터 결과가 전부 요청한 카테고리',
      cIds.length > 0 && (bboxCulture.json.items ?? []).every((i: any) => i.categoryCode === 'CULTURE'),
      `codes=${[...new Set((bboxCulture.json?.items ?? []).map((i: any) => i.categoryCode))].join(',')}`,
    );
    await sleep(450);

    // 좁은 영역 — 관광지(37.5,127.0) 한 점만 들어가게
    const bboxTight = await hit('/api/v1/map/places?swLat=37.495&swLng=126.995&neLat=37.505&neLng=127.005', { token });
    const tIds: string[] = (bboxTight.json?.items ?? []).map((i: any) => i.placeId);
    check(
      'MAP-BE-003 좁은 bbox 는 그 안의 장소만(관광지 포함, 밖의 문화·음식 제외)',
      tIds.includes(P_ATTRACTION) && !tIds.includes(P_CULTURE) && !tIds.includes(P_FOOD),
      `ids=${tIds.join(',')}`,
    );
    await sleep(2100);

    // 빈 영역(제주 앞바다) — 빈 결과가 정상(에러 아님)
    const bboxEmpty = await hit('/api/v1/map/places?swLat=33.0&swLng=125.0&neLat=33.1&neLng=125.1', { token });
    check('MAP-BE-003 빈 영역은 빈 배열 + 200(에러 아님)', bboxEmpty.status === 200 && bboxEmpty.json?.total === 0 && Array.isArray(bboxEmpty.json?.items), `status=${bboxEmpty.status} body=${JSON.stringify(bboxEmpty.json)}`);
    await sleep(450);

    // max count 제한 — limit=2 로 자르고 truncated 표시
    const bboxLimited = await hit(`/api/v1/map/places?${BBOX_ALL}&limit=2`, { token });
    check(
      'MAP-BE-003 limit 으로 최대 개수 제한 + truncated=true',
      bboxLimited.json?.total === 2 && bboxLimited.json?.truncated === true,
      `total=${bboxLimited.json?.total} truncated=${bboxLimited.json?.truncated}`,
    );
    await sleep(2100);
    const bboxNotTruncated = await hit('/api/v1/map/places?swLat=37.495&swLng=126.995&neLat=37.505&neLng=127.005&limit=200', { token });
    check('MAP-BE-003 결과가 limit 이하면 truncated=false', bboxNotTruncated.json?.truncated === false, `truncated=${bboxNotTruncated.json?.truncated} total=${bboxNotTruncated.json?.total}`);
    await sleep(2100);

    // 잘못된 bbox
    const bboxInverted = await hit('/api/v1/map/places?swLat=37.6&swLng=127.1&neLat=37.4&neLng=126.9', { token });
    check('MAP-BE-003 sw>=ne 는 400 VALIDATION', bboxInverted.status === 400 && bboxInverted.json?.error?.code === 'VALIDATION', `status=${bboxInverted.status} code=${bboxInverted.json?.error?.code}`);
    await sleep(600);
    const bboxHuge = await hit('/api/v1/map/places?swLat=20&swLng=100&neLat=50&neLng=140', { token });
    check('MAP-BE-003 과대 영역은 400 BBOX_TOO_LARGE(전수 스캔 방지)', bboxHuge.status === 400 && bboxHuge.json?.error?.code === 'BBOX_TOO_LARGE', `status=${bboxHuge.status} code=${bboxHuge.json?.error?.code}`);
    await sleep(600);
    const bboxMissing = await hit('/api/v1/map/places?swLat=37.4&swLng=126.9', { token });
    check('MAP-BE-003 bbox 파라미터 누락은 400', bboxMissing.status === 400, `status=${bboxMissing.status}`);
    await sleep(600);
    const bboxNoAuth = await hit(`/api/v1/map/places?${BBOX_ALL}`);
    check('MAP-BE-003 인증 필요(비인증 401)', bboxNoAuth.status === 401, `status=${bboxNoAuth.status}`);
    await sleep(450);

    // ── MAP-BE-008: 관련 다이어리 목록 ──
    // 위 mk() 로 이미 completed+public 1건이 있다. 여기에 랭킹·필터 검증용을 더 만든다.
    const DIARY_AUTHOR = 90402; // 활성 작성자(다른 사람 다이어리도 나와야 함)
    const WITHDRAWN_AUTHOR = 90403; // 탈퇴 작성자 — 트립은 남아있지만 목록에서 빠져야 함
    for (const id of [DIARY_AUTHOR, WITHDRAWN_AUTHOR]) {
      await prisma.user.upsert({
        where: { id: BigInt(id) },
        create: { id: BigInt(id), email: `map-diary-${id}@test.local`, nickname: `작성자${id}`, isTest: true },
        update: { deletedAt: null, status: 'active', nickname: `작성자${id}` },
      });
    }

    const mkDiary = async (authorId: number, likeCount: number, publishedAt: Date, opts: { withCover?: boolean } = {}) => {
      let coverMediaId: bigint | undefined;
      if (opts.withCover) {
        const m = await prisma.media.create({
          data: { ownerId: BigInt(authorId), mime: 'image/jpeg', storageKey: `verify/map-diary-${authorId}-${likeCount}`, thumbKey: `verify/map-diary-thumb-${authorId}-${likeCount}`, status: 'ready' },
        });
        coverMediaId = m.id;
      }
      const trip = await prisma.trip.create({
        data: { userId: BigInt(authorId), title: `다이어리 like=${likeCount}`, status: 'completed', visibility: 'public', likeCount, publishedAt, coverMediaId },
      });
      await prisma.tripItem.create({ data: { tripId: trip.id, kind: 'photo', capturedAt: new Date(), placeContentId: P_ATTRACTION, order: 1 } });
      return trip.id;
    };

    const dHigh = await mkDiary(DIARY_AUTHOR, 10, new Date('2026-01-01'), { withCover: true }); // 최고 점수
    const dTieOld = await mkDiary(DIARY_AUTHOR, 5, new Date('2026-01-01')); // 동점(오래됨)
    const dTieNew = await mkDiary(DIARY_AUTHOR, 5, new Date('2026-06-01')); // 동점(최신) → 앞서야 함
    const dWithdrawn = await mkDiary(WITHDRAWN_AUTHOR, 99, new Date('2026-07-01')); // 점수 최고지만 탈퇴 → 제외
    // 확정 전 상태에서 한 번 조회해 "탈퇴 처리 전에는 보이던" 것을 확인
    const beforeWithdraw = await hit(`/api/v1/map/places/${P_ATTRACTION}/diaries?pageSize=50`, { token });
    const beforeIds = (beforeWithdraw.json?.items ?? []).map((i: any) => i.tripId);
    check('MAP-BE-008 작성자가 활성일 땐 그 다이어리가 목록에 있음(대조군)', beforeIds.includes(dWithdrawn.toString()), `ids=${beforeIds.join(',')}`);
    await sleep(450);

    // 작성자만 탈퇴 처리(트립은 그대로 남김 — P4 에서 tombstone 이 먼저 확정되고 diary target 이
    // 실패하면 실제로 생길 수 있는 상태)
    await prisma.user.update({ where: { id: BigInt(WITHDRAWN_AUTHOR) }, data: { deletedAt: new Date(), status: 'deleted' } });

    const diaries = await hit(`/api/v1/map/places/${P_ATTRACTION}/diaries?pageSize=50`, { token });
    const dItems: any[] = diaries.json?.items ?? [];
    const dIds = dItems.map((i) => i.tripId);
    check('MAP-BE-008 관련 다이어리 목록 200', diaries.status === 200, `status=${diaries.status}`);
    check('MAP-BE-008/015 탈퇴 작성자의 다이어리 제외', !dIds.includes(dWithdrawn.toString()), `ids=${dIds.join(',')}`);
    check(
      'MAP-BE-008/015 비공개·미완료·삭제 다이어리 제외',
      !dIds.includes(tripIds[1].toString()) && !dIds.includes(tripIds[2].toString()) && !dIds.includes(tripIds[3].toString()),
      `ids=${dIds.join(',')}`,
    );
    check('MAP-BE-008 COMPLETED+PUBLIC 다이어리는 포함', dIds.includes(dHigh.toString()) && dIds.includes(tripIds[0].toString()), `ids=${dIds.join(',')}`);
    await sleep(450);

    // 카드 필드
    const cardHigh = dItems.find((i) => i.tripId === dHigh.toString());
    check(
      'MAP-BE-008 카드 필드(제목·작성자·게시일·좋아요수·점수)',
      cardHigh && cardHigh.title === '다이어리 like=10' && cardHigh.authorNickname === `작성자${DIARY_AUTHOR}` && typeof cardHigh.publishedAt === 'string' && cardHigh.likeCount === 10 && typeof cardHigh.relevanceScore === 'number',
      `card=${JSON.stringify(cardHigh)}`,
    );
    check('MAP-BE-008 썸네일 presign(표지 있는 다이어리)', typeof cardHigh?.thumbnailUrl === 'string' && cardHigh.thumbnailUrl.includes('map-diary-thumb'), `thumb=${cardHigh?.thumbnailUrl}`);
    const cardNoCover = dItems.find((i) => i.tripId === dTieOld.toString());
    check('MAP-BE-008 표지 없으면 thumbnailUrl=null(에러 아님)', cardNoCover?.thumbnailUrl === null, `thumb=${cardNoCover?.thumbnailUrl}`);

    // 랭킹
    check('MAP-BE-008 랭킹 — 좋아요 많은 다이어리가 위', dIds.indexOf(dHigh.toString()) < dIds.indexOf(dTieNew.toString()), `order=${dIds.join(',')}`);
    check(
      'MAP-BE-008 랭킹 — 동점이면 최신 게시일 우선',
      dIds.indexOf(dTieNew.toString()) < dIds.indexOf(dTieOld.toString()),
      `tieNew=${dIds.indexOf(dTieNew.toString())} tieOld=${dIds.indexOf(dTieOld.toString())}`,
    );
    const scoreHigh = cardHigh?.relevanceScore;
    const scoreTie = dItems.find((i) => i.tripId === dTieNew.toString())?.relevanceScore;
    check('MAP-BE-008 점수가 좋아요에 따라 실제로 다름', typeof scoreHigh === 'number' && typeof scoreTie === 'number' && scoreHigh > scoreTie, `high=${scoreHigh} tie=${scoreTie}`);

    // signals 플래그(정직성)
    // 2026-09-10 — SavedDiary(북마크) 신설로 save 가 'not_collected' → 'available' 로 바뀌었다.
    // view 는 여전히 미집계라 그 사실을 계속 정직하게 노출해야 한다(전부 available 로 위장하면 안 됨).
    check(
      'MAP-BE-008 signals 로 집계 상태를 정직하게 노출(save 는 실집계, view 는 아직 미집계)',
      diaries.json?.signals?.like === 'available' && diaries.json?.signals?.save === 'available' && diaries.json?.signals?.view === 'not_collected',
      `signals=${JSON.stringify(diaries.json?.signals)} damping=${diaries.json?.damping}`,
    );
    await sleep(450);

    // diaryCount 와 목록 길이 일치(P1 소수정의 핵심)
    const detailAfter = await hit(`/api/v1/map/places/${P_ATTRACTION}`, { token });
    check(
      'MAP-BE-005/008 상세 diaryCount 와 목록 total 이 정확히 일치(탈퇴 필터 포함)',
      detailAfter.json?.diaryCount === diaries.json?.total,
      `diaryCount=${detailAfter.json?.diaryCount} listTotal=${diaries.json?.total}`,
    );
    await sleep(450);

    // 페이지네이션
    const p1 = await hit(`/api/v1/map/places/${P_ATTRACTION}/diaries?page=1&pageSize=2`, { token });
    const p2 = await hit(`/api/v1/map/places/${P_ATTRACTION}/diaries?page=2&pageSize=2`, { token });
    const p1Ids = (p1.json?.items ?? []).map((i: any) => i.tripId);
    const p2Ids = (p2.json?.items ?? []).map((i: any) => i.tripId);
    check('MAP-BE-008 페이지네이션 — pageSize 만큼', p1Ids.length === 2, `count=${p1Ids.length}`);
    check('MAP-BE-008 페이지네이션 — page2 는 겹치지 않음', p1Ids.every((id: string) => !p2Ids.includes(id)), `p1=${p1Ids.join(',')} p2=${p2Ids.join(',')}`);
    check('MAP-BE-008 페이지네이션 — hasNext/total 정합', p1.json?.hasNext === (2 < p1.json?.total), `hasNext=${p1.json?.hasNext} total=${p1.json?.total}`);
    await sleep(2100);

    // 빈 장소
    const emptyDiaries = await hit(`/api/v1/map/places/${P_CULTURE}/diaries`, { token });
    check('MAP-BE-008 방문 다이어리 없는 장소는 빈 목록 200', emptyDiaries.status === 200 && emptyDiaries.json?.total === 0 && Array.isArray(emptyDiaries.json?.items), `body=${JSON.stringify(emptyDiaries.json?.items)} total=${emptyDiaries.json?.total}`);
    await sleep(450);

    // ── P4: 탈퇴/삭제 라이프사이클 정합 ──────────────────────────────────────
    // 조사 결과(2026-08-30): 탈퇴는 트립을 **하드삭제**하고 유저만 tombstone 한다
    // (AccountService.runDiaryTarget → trip.deleteMany). 그래서 지도 쪽에 따로 만들 tombstone 은
    // 없고, 여기서는 "필터가 실제 라이프사이클과 정합한가"만 증명한다(코드 변경 없음).

    // ① 중간상태 시뮬 — tombstone 은 트랜잭션 안에서 확정되지만 runTargets 는 트랜잭션 밖이라,
    //    diary target 이 재시도 끝에 실패하면 "유저 status=deleted + 트립 잔존"이 실제로 가능하다.
    //    그 상태를 강제로 만들어 목록·개수가 **둘 다** 빠지고 서로 어긋나지 않는지 본다.
    //    (위에서 WITHDRAWN_AUTHOR 를 이미 deleted 로 만들고 트립 dWithdrawn 은 남겨둔 상태)
    const midStateTrip = await prisma.trip.findUnique({ where: { id: dWithdrawn } });
    const midStateUser = await prisma.user.findUnique({ where: { id: BigInt(WITHDRAWN_AUTHOR) } });
    check(
      'P4 중간상태 실제로 만들어짐(유저 deleted + 트립 잔존)',
      midStateUser?.status === 'deleted' && midStateUser?.deletedAt !== null && midStateTrip !== null && midStateTrip.isDeleted === false,
      `userStatus=${midStateUser?.status} tripExists=${midStateTrip !== null} tripIsDeleted=${midStateTrip?.isDeleted}`,
    );

    const midList = await hit(`/api/v1/map/places/${P_ATTRACTION}/diaries?pageSize=50`, { token });
    const midDetail = await hit(`/api/v1/map/places/${P_ATTRACTION}`, { token });
    const midIds = (midList.json?.items ?? []).map((i: any) => i.tripId);
    check('P4 중간상태 — 관련 다이어리 목록에서 제외', !midIds.includes(dWithdrawn.toString()), `ids=${midIds.join(',')}`);
    check(
      'P4 중간상태 — diaryCount 와 목록 total 이 여전히 일치(어긋남 없음)',
      midDetail.json?.diaryCount === midList.json?.total,
      `diaryCount=${midDetail.json?.diaryCount} listTotal=${midList.json?.total}`,
    );
    check(
      'P4 중간상태 — 탈퇴 tombstone 닉네임이 목록에 노출되지 않음',
      !(midList.json?.items ?? []).some((i: any) => String(i.authorNickname ?? '').includes('탈퇴')),
      `authors=${(midList.json?.items ?? []).map((i: any) => i.authorNickname).join(',')}`,
    );
    await sleep(450);

    // ② 네 화면 명시적 고정 — 마커·bbox 는 "장소" 데이터라 트립 라이프사이클과 **무관한 게 정답**.
    //    (탈퇴자 본인 찜은 savedPlace.deleteMany 로 지워져 자연히 사라지지만, 남의 탈퇴가 내 마커를
    //     건드리면 오히려 버그다 — 그 경계를 회귀로 못박는다.)
    const p4Markers = await hit('/api/v1/map/saved-markers', { token });
    check(
      'P4 화면고정 — 남의 탈퇴는 내 지도 마커에 영향 없음(장소 데이터라 무관이 정답)',
      p4Markers.status === 200 && (p4Markers.json?.items ?? []).some((i: any) => i.placeId === P_ATTRACTION),
      `total=${p4Markers.json?.total}`,
    );
    await sleep(450);
    const p4Bbox = await hit('/api/v1/map/places?swLat=37.4&swLng=126.9&neLat=37.6&neLng=127.1&limit=200', { token });
    check(
      'P4 화면고정 — 남의 탈퇴는 bbox 결과에 영향 없음',
      p4Bbox.status === 200 && (p4Bbox.json?.items ?? []).some((i: any) => i.placeId === P_ATTRACTION),
      `total=${p4Bbox.json?.total}`,
    );
    await sleep(450);

    // ③ 트립 자체 삭제(soft-delete) — 개별 다이어리 삭제 경로(trips.remove)와 동일한 상태를 만들어
    //    목록·개수에서 동시에 빠지는지. (탈퇴가 아니라 "작성자는 멀쩡한데 글만 지운" 케이스)
    await prisma.trip.update({ where: { id: dHigh }, data: { isDeleted: true, deletedAt: new Date() } });
    const afterSoftDelete = await hit(`/api/v1/map/places/${P_ATTRACTION}/diaries?pageSize=50`, { token });
    const afterSoftDetail = await hit(`/api/v1/map/places/${P_ATTRACTION}`, { token });
    check(
      'P4 트립 soft-delete 시 목록·개수에서 동시에 빠짐',
      !(afterSoftDelete.json?.items ?? []).some((i: any) => i.tripId === dHigh.toString()) &&
        afterSoftDetail.json?.diaryCount === afterSoftDelete.json?.total,
      `ids=${(afterSoftDelete.json?.items ?? []).map((i: any) => i.tripId).join(',')} count=${afterSoftDetail.json?.diaryCount} total=${afterSoftDelete.json?.total}`,
    );
    await prisma.trip.update({ where: { id: dHigh }, data: { isDeleted: false, deletedAt: null } });
    await sleep(450);

    // ④ 하드삭제(실제 탈퇴 완료 상태) — 트립이 물리적으로 사라지면 조회 대상 자체가 없다.
    //    tombstone 을 따로 안 만든 근거를 회귀로 고정한다.
    await prisma.tripItem.deleteMany({ where: { tripId: dWithdrawn } });
    await prisma.trip.delete({ where: { id: dWithdrawn } });
    const afterHardDelete = await hit(`/api/v1/map/places/${P_ATTRACTION}/diaries?pageSize=50`, { token });
    check(
      'P4 하드삭제(탈퇴 완료) 후에도 목록 정상 — 삭제 표식 없이 그냥 사라짐',
      afterHardDelete.status === 200 && !(afterHardDelete.json?.items ?? []).some((i: any) => i.tripId === dWithdrawn.toString()),
      `status=${afterHardDelete.status} ids=${(afterHardDelete.json?.items ?? []).map((i: any) => i.tripId).join(',')}`,
    );
    await sleep(450);

    // 정리
    await prisma.tripItem.deleteMany({ where: { tripId: { in: [dHigh, dTieOld, dTieNew, dWithdrawn] } } });
    await prisma.trip.deleteMany({ where: { id: { in: [dHigh, dTieOld, dTieNew, dWithdrawn] } } });
    await prisma.media.deleteMany({ where: { ownerId: { in: [BigInt(DIARY_AUTHOR), BigInt(WITHDRAWN_AUTHOR)] } } });
    await prisma.user.deleteMany({ where: { id: { in: [BigInt(DIARY_AUTHOR), BigInt(WITHDRAWN_AUTHOR)] } } });

    // ── P5: 길찾기(MAP-BE-010/011/012/013) ─────────────────────────────────
    // ⚠️ CAR 만 실제 외부 호출(카카오 모빌리티 실 API) — 쿼터 절약 위해 최소 횟수만.
    const SEOUL = { lat: 37.5796, lng: 126.977 }; // 경복궁
    const NAMSAN = { lat: 37.5512, lng: 126.9883 };

    const carRoute = await hit('/api/v1/map/directions', {
      method: 'POST',
      token,
      body: { origin: SEOUL, destination: { ...NAMSAN, placeId: P_ATTRACTION }, mode: 'CAR' },
    });
    check('MAP-BE-010/011 CAR 길찾기 200 + supported', carRoute.status === 200 && carRoute.json?.supported === true, `status=${carRoute.status} body=${JSON.stringify(carRoute.json?.reason ?? '')}`);
    const route0 = carRoute.json?.routes?.[0];
    check(
      'MAP-BE-011 공통 구조 정규화(거리·시간·routeType)',
      route0 && route0.routeType === 'recommended' && route0.distanceMeters > 0 && route0.durationSeconds > 0,
      `route=${JSON.stringify(route0 && { routeType: route0.routeType, distanceMeters: route0.distanceMeters, durationSeconds: route0.durationSeconds, cost: route0.cost })}`,
    );
    check('MAP-BE-011 provider 표기', carRoute.json?.provider === 'kakao-mobility', `provider=${carRoute.json?.provider}`);
    check(
      'MAP-BE-011 대안 경로를 지어내지 않음(카카오가 1개만 주므로 alternative 없음)',
      (carRoute.json?.routes ?? []).filter((r: any) => r.routeType === 'alternative').length === 0,
      `routeTypes=${(carRoute.json?.routes ?? []).map((r: any) => r.routeType).join(',')}`,
    );

    // polyline 좌표 순서 정합 — 카카오는 [lng,lat] flat 이라 뒤집어 담아야 한다.
    // 서울권 경로면 lat 은 33~39, lng 은 124~132 범위에 있어야 한다(뒤집혔으면 즉시 범위를 벗어남).
    const poly: any[] = route0?.polyline ?? [];
    check(
      'MAP-BE-011 polyline 좌표 순서 정합(lat/lng 안 뒤바뀜)',
      poly.length > 1 && poly.every((p) => p.lat > 33 && p.lat < 39 && p.lng > 124 && p.lng < 132),
      `points=${poly.length} first=${JSON.stringify(poly[0])}`,
    );
    check('MAP-BE-011 polyline 이 출발지 근처에서 시작', poly.length > 0 && Math.abs(poly[0].lat - SEOUL.lat) < 0.05 && Math.abs(poly[0].lng - SEOUL.lng) < 0.05, `first=${JSON.stringify(poly[0])}`);

    // 키 비노출 — 응답 전체를 문자열로 훑어 REST 키가 섞이지 않았는지
    const kakaoKey = (process.env.KAKAO_REST_KEY ?? '').trim();
    check(
      'P5 키 비노출 — 응답 어디에도 KAKAO_REST_KEY 없음',
      kakaoKey.length > 0 && !JSON.stringify(carRoute.json).includes(kakaoKey),
      `keyLen=${kakaoKey.length}`,
    );
    await sleep(450);

    // 미지원 3종 — 200 + supported:false + PROVIDER_UNSUPPORTED, 외부 호출 0회
    const statsBefore = await prisma.externalApiDailyStat.findFirst({ where: { service: 'kakao', date: kstYmd() } });
    const callsBefore = statsBefore?.callCount ?? 0;
    for (const mode of ['TRANSIT', 'WALK', 'BICYCLE']) {
      const r = await hit('/api/v1/map/directions', { method: 'POST', token, body: { origin: SEOUL, destination: NAMSAN, mode } });
      check(
        `MAP-BE-010/012 ${mode} 은 200 + supported:false + PROVIDER_UNSUPPORTED(에러 아님)`,
        r.status === 200 && r.json?.supported === false && r.json?.reason === 'PROVIDER_UNSUPPORTED' && Array.isArray(r.json?.routes) && r.json.routes.length === 0 && r.json?.provider === null,
        `status=${r.status} body=${JSON.stringify(r.json)}`,
      );
      await sleep(500);
    }
    const statsAfter = await prisma.externalApiDailyStat.findFirst({ where: { service: 'kakao', date: kstYmd() } });
    check(
      'MAP-BE-010 미지원 수단은 외부 호출을 아예 안 함(카카오 호출수 증가 0)',
      (statsAfter?.callCount ?? 0) === callsBefore,
      `before=${callsBefore} after=${statsAfter?.callCount ?? 0}`,
    );
    await sleep(450);

    // 012 — 수단만 바꿔 재호출해도 출발·도착 유지(서버 무상태라 body 그대로면 동일 결과)
    const carAgain = await hit('/api/v1/map/directions', {
      method: 'POST',
      token,
      body: { origin: SEOUL, destination: { ...NAMSAN, placeId: P_ATTRACTION }, mode: 'CAR' },
    });
    // ⚠️ 거리 "완전 일치"로 단언하면 안 된다 — 카카오는 실시간 교통을 반영해 같은 출발·도착이라도
    // 시점에 따라 경로가 바뀐다(실측: 같은 좌표가 6308m → 6035m). 012 의 의도는 "수단을 바꿨다
    // 돌아와도 출발·도착이 유지된다"이므로, 같은 구간임을 보일 정도의 허용오차로 검증한다.
    const againDist = carAgain.json?.routes?.[0]?.distanceMeters;
    check(
      'MAP-BE-012 수단 변경 후 CAR 로 되돌려도 출발·도착 유지(같은 구간 경로)',
      carAgain.json?.supported === true &&
        typeof againDist === 'number' &&
        typeof route0?.distanceMeters === 'number' &&
        Math.abs(againDist - route0.distanceMeters) / route0.distanceMeters < 0.3,
      `first=${route0?.distanceMeters} again=${againDist} (실시간 교통으로 소폭 변동은 정상)`,
    );
    await sleep(450);

    // 유효성
    const badCoord = await hit('/api/v1/map/directions', { method: 'POST', token, body: { origin: { lat: 999, lng: 126.9 }, destination: NAMSAN, mode: 'CAR' } });
    check('MAP-BE-010 잘못된 좌표는 400', badCoord.status === 400, `status=${badCoord.status}`);
    await sleep(500);
    const badMode = await hit('/api/v1/map/directions', { method: 'POST', token, body: { origin: SEOUL, destination: NAMSAN, mode: 'TELEPORT' } });
    check('MAP-BE-010 알 수 없는 이동수단은 400', badMode.status === 400, `status=${badMode.status}`);
    await sleep(500);
    const noAuthRoute = await hit('/api/v1/map/directions', { method: 'POST', body: { origin: SEOUL, destination: NAMSAN, mode: 'CAR' } });
    check('P5 길찾기도 인증 필요(비인증 401)', noAuthRoute.status === 401, `status=${noAuthRoute.status}`);
    await sleep(2100);

    // 013 — 외부 안내 파라미터 + NAVIGATION_START
    const nav = await hit('/api/v1/map/directions/navigate', {
      method: 'POST',
      token,
      body: { origin: SEOUL, destination: { ...NAMSAN, placeId: P_ATTRACTION }, mode: 'CAR' },
    });
    check(
      'MAP-BE-013 안내 파라미터 생성(딥링크·웹폴백)',
      nav.status === 200 && nav.json?.supported === true && typeof nav.json?.deepLink === 'string' && typeof nav.json?.webUrl === 'string' && nav.json?.handoff === 'external-navi',
      `body=${JSON.stringify(nav.json)}`,
    );
    check(
      'MAP-BE-013 안내 링크에 출발지(현위치) 좌표가 안 실림(DATA-009-④)',
      !String(nav.json?.deepLink).includes(String(SEOUL.lat)) && !String(nav.json?.webUrl).includes(String(SEOUL.lat)),
      `deepLink=${nav.json?.deepLink}`,
    );
    // MAP-BE-013 — 딥링크 목적지 라벨. 예전에는 이름을 아예 안 넘겨서 안내 화면에 항상
    // fallback("목적지")이 떴다. placeId 가 오면 캐시의 실제 장소명이 들어가야 한다.
    check(
      'MAP-BE-013 딥링크·웹URL 에 실제 장소명이 들어감(fallback "목적지" 아님)',
      String(nav.json?.deepLink).includes(encodeURIComponent('검증 관광지')) &&
        String(nav.json?.webUrl).includes(encodeURIComponent('검증 관광지')) &&
        !String(nav.json?.deepLink).includes(encodeURIComponent('목적지')),
      `deepLink=${nav.json?.deepLink}`,
    );
    check(
      'MAP-BE-013 장소명이 URL 인코딩됨(공백·한글이 raw 로 안 들어감)',
      !String(nav.json?.deepLink).includes('검증 관광지') && !String(nav.json?.webUrl).includes('검증 관광지'),
      `deepLink=${nav.json?.deepLink}`,
    );
    await sleep(450);

    // placeId 없이(좌표만) 보내는 건 정상 경로다 — 이름을 못 찾아도 200 이어야 하고 fallback 라벨이 붙는다.
    const navNoPlace = await hit('/api/v1/map/directions/navigate', {
      method: 'POST',
      token,
      body: { origin: SEOUL, destination: NAMSAN, mode: 'CAR' },
    });
    check(
      'MAP-BE-013 placeId 없으면 fallback 라벨 + 200(실패 아님)',
      navNoPlace.status === 200 &&
        navNoPlace.json?.supported === true &&
        String(navNoPlace.json?.deepLink).includes(encodeURIComponent('목적지')),
      `status=${navNoPlace.status} deepLink=${navNoPlace.json?.deepLink}`,
    );
    await sleep(450);

    // 캐시에 없는 placeId → 조회는 성공하지만 결과가 없다. 안내가 실패하면 안 된다(best-effort).
    const navUnknownPlace = await hit('/api/v1/map/directions/navigate', {
      method: 'POST',
      token,
      body: { origin: SEOUL, destination: { ...NAMSAN, placeId: 'map-verify-does-not-exist' }, mode: 'CAR' },
    });
    check(
      'MAP-BE-013 캐시에 없는 placeId 여도 fallback 라벨 + 200',
      navUnknownPlace.status === 200 && String(navUnknownPlace.json?.deepLink).includes(encodeURIComponent('목적지')),
      `status=${navUnknownPlace.status} deepLink=${navUnknownPlace.json?.deepLink}`,
    );
    await sleep(450);

    // MAP-BE-013 — 길찾기를 카카오 앱에 전면 위임하면서 navigate 는 directions(모빌리티 CAR-only)의
    // 제약에서 분리됐다. 이제 도보·대중교통·자전거도 카카오맵 길찾기 스킴으로 유효한 링크를 준다
    // (예전 단언: WALK 가 supported:false + 링크 null 이었음).
    for (const [mode, by] of [['WALK', 'foot'], ['TRANSIT', 'publictransit'], ['BICYCLE', 'bicycle']] as const) {
      const nav = await hit('/api/v1/map/directions/navigate', { method: 'POST', token, body: { destination: NAMSAN, mode } });
      check(
        `MAP-BE-013 ${mode} 은 카카오맵 스킴 딥링크·웹URL 을 준다(by=${by})`,
        nav.json?.supported === true &&
          String(nav.json?.deepLink).startsWith('kakaomap://route?ep=') &&
          String(nav.json?.deepLink).includes(`&by=${by}`) &&
          String(nav.json?.webUrl).startsWith('https://m.map.kakao.com/scheme/route?ep=') &&
          // 출발지(sp)는 절대 싣지 않는다 — DATA-009-④
          !String(nav.json?.deepLink).includes('sp=') &&
          !String(nav.json?.webUrl).includes('sp='),
        `body=${JSON.stringify(nav.json)}`,
      );
      await sleep(450);
    }

    // CAR 는 기존 카카오내비 경로 유지 — 목적지 라벨(name=)이 실리는 건 이 스킴뿐이라 안 건드렸다.
    const navCar = await hit('/api/v1/map/directions/navigate', { method: 'POST', token, body: { destination: NAMSAN, mode: 'CAR' } });
    check(
      'MAP-BE-013 CAR 은 카카오내비 스킴 + 목적지 라벨 유지',
      navCar.json?.supported === true &&
        String(navCar.json?.deepLink).startsWith('kakaonavi://navigate?name=') &&
        !String(navCar.json?.deepLink).includes('sp='),
      `body=${JSON.stringify(navCar.json)}`,
    );
    await sleep(450);
    const navEvents = await prisma.behaviorLog.findMany({ where: { userId: BigInt(USER), action: 'NAVIGATION_START' } });
    check('MAP-BE-013/014 NAVIGATION_START 기록됨', navEvents.length >= 1, `count=${navEvents.length}`);
    check(
      'MAP-BE-013 행동로그에 좌표가 저장되지 않음(placeId·mode 만)',
      navEvents.every((e) => !JSON.stringify(e.meta ?? {}).includes(String(SEOUL.lat))),
      `meta=${JSON.stringify(navEvents[0]?.meta)}`,
    );
    const routeEvents = await prisma.behaviorLog.findMany({ where: { userId: BigInt(USER), action: 'ROUTE_REQUEST' } });
    check('MAP-BE-014 ROUTE_REQUEST 기록됨(미지원 수단 포함)', routeEvents.length >= 4, `count=${routeEvents.length}`);
    await sleep(450);

    // ── P6: 009 거리 마감 + 014 행동이벤트 총정리 ────────────────────────────
    // A. MAP-BE-009 — 서버가 직선거리를 계산해 주고, 길찾기 실이동거리와 필드가 분리되는지.
    const p6Detail = await hit(`/api/v1/map/places/${P_ATTRACTION}?lat=37.6&lng=127.0`, { token });
    const p6DetailNoLoc = await hit(`/api/v1/map/places/${P_ATTRACTION}`, { token });
    check(
      'MAP-BE-009 현위치 주면 서버가 직선거리(distanceKm) 계산해 반환',
      typeof p6Detail.json?.distanceKm === 'number' && p6Detail.json.distanceKm > 0,
      `distanceKm=${p6Detail.json?.distanceKm}`,
    );
    check('MAP-BE-009 현위치 없으면 distanceKm 키 자체가 없음(미제공과 0km 구분)', !('distanceKm' in (p6DetailNoLoc.json ?? {})), `keys=${Object.keys(p6DetailNoLoc.json ?? {}).filter((k) => k.includes('distance')).join(',') || '(없음)'}`);
    check(
      'MAP-BE-009-④ 상세의 직선거리(distanceKm)와 길찾기 실이동거리(distanceMeters)가 다른 필드로 분리',
      'distanceKm' in (p6Detail.json ?? {}) &&
        !('distanceMeters' in (p6Detail.json ?? {})) &&
        typeof route0?.distanceMeters === 'number' &&
        !('distanceKm' in (route0 ?? {})),
      `상세=${Object.keys(p6Detail.json ?? {}).filter((k) => k.toLowerCase().includes('distance')).join(',')} 경로=${Object.keys(route0 ?? {}).filter((k: string) => k.toLowerCase().includes('distance')).join(',')}`,
    );
    await sleep(450);

    // B. MAP-BE-014 — 서버 발화 액션이 전부 실제로 적재됐는지(껍데기 0개)
    const SERVER_EMITTED = ['MAP_ENTER', 'MAP_SEARCH', 'MAP_FILTER', 'PLACE_SAVE', 'PLACE_UNSAVE', 'PLACE_DETAIL_VIEW', 'DIARY_IMPRESSION', 'ROUTE_REQUEST', 'NAVIGATION_START'];
    const logged = await prisma.behaviorLog.groupBy({ by: ['action'], where: { userId: BigInt(USER) }, _count: { _all: true } });
    const loggedActions = new Set(logged.map((l) => l.action));
    const missing = SERVER_EMITTED.filter((a) => !loggedActions.has(a));
    check(
      'MAP-BE-014 서버 발화 액션 9종이 전부 실제로 적재됨(껍데기 0개)',
      missing.length === 0,
      `적재됨=${[...loggedActions].sort().join(',')} 누락=${missing.join(',') || '없음'}`,
    );

    // client-emitted 2종은 서버가 안 쏘는 게 정상 — 대신 POST /behaviors 로 받을 수 있어야 한다.
    check(
      'MAP-BE-014 client-emitted 액션은 서버가 안 쏨(정상)',
      !loggedActions.has('MAP_MARKER_CLICK') && !loggedActions.has('DIARY_CLICK'),
      `서버발화여부=${loggedActions.has('MAP_MARKER_CLICK')}/${loggedActions.has('DIARY_CLICK')}`,
    );
    const clientEmit = await hit('/api/v1/behaviors', { method: 'POST', token, body: { action: 'DIARY_CLICK', contentId: P_ATTRACTION, categoryCode: 'ATTRACTION' } });
    check('MAP-BE-014 client-emitted 액션을 POST /behaviors 로 보낼 수 있음', clientEmit.status === 201, `status=${clientEmit.status}`);
    await sleep(500);
    const markerClick = await hit('/api/v1/behaviors', { method: 'POST', token, body: { action: 'MAP_MARKER_CLICK', contentId: P_ATTRACTION } });
    check('MAP-BE-014 MAP_MARKER_CLICK 도 클라이언트 전송 가능', markerClick.status === 201, `status=${markerClick.status}`);
    await sleep(500);

    // 014-② 장소 행동 축(place_id/category_code/region_id)
    const detailView = await prisma.behaviorLog.findFirst({ where: { userId: BigInt(USER), action: 'PLACE_DETAIL_VIEW' }, orderBy: { id: 'desc' } });
    check(
      'MAP-BE-014-② PLACE_DETAIL_VIEW 에 place_id·category_code·region_id 연결',
      detailView?.contentId === P_ATTRACTION && detailView?.categoryCode === 'ATTRACTION' && detailView?.regionId === 100,
      `contentId=${detailView?.contentId} category=${detailView?.categoryCode} region=${detailView?.regionId}`,
    );
    const routeReq = await prisma.behaviorLog.findFirst({ where: { userId: BigInt(USER), action: 'ROUTE_REQUEST', contentId: P_ATTRACTION }, orderBy: { id: 'desc' } });
    check(
      'MAP-BE-014-② ROUTE_REQUEST 에도 category_code 축 보강',
      routeReq?.categoryCode === 'ATTRACTION' && routeReq?.regionId === 100,
      `category=${routeReq?.categoryCode} region=${routeReq?.regionId}`,
    );

    // 014-③ 다이어리 행동(diary_id + 시작 place_id)
    const impression = await prisma.behaviorLog.findFirst({ where: { userId: BigInt(USER), action: 'DIARY_IMPRESSION' }, orderBy: { id: 'desc' } });
    const impMeta: any = impression?.meta ?? {};
    check(
      'MAP-BE-014-③ DIARY_IMPRESSION 에 시작 place_id(contentId) + diary_id 목록',
      impression?.contentId === P_ATTRACTION && Array.isArray(impMeta.diaryIds) && impMeta.diaryIds.length > 0,
      `contentId=${impression?.contentId} diaryIds=${JSON.stringify(impMeta.diaryIds)}`,
    );

    // MAP_FILTER — "전체"일 땐 안 쏘고, 실제 필터가 걸렸을 때만
    const filterEvents = await prisma.behaviorLog.findMany({ where: { userId: BigInt(USER), action: 'MAP_FILTER' } });
    check(
      'MAP-BE-004/014 MAP_FILTER 는 실제 필터가 걸렸을 때만 발화(전체 선택은 안 쏨)',
      filterEvents.length > 0 && filterEvents.every((e) => Array.isArray((e.meta as any)?.categories) && (e.meta as any).categories.length < 7),
      `count=${filterEvents.length} sample=${JSON.stringify(filterEvents[0]?.meta)}`,
    );

    // ⚠️ P5 정합 — 어떤 행동로그에도 좌표 원본이 없어야 한다(bbox 포함)
    const allLogs = await prisma.behaviorLog.findMany({ where: { userId: BigInt(USER) } });
    const coordLeak = allLogs.filter((l) => {
      const blob = JSON.stringify(l.meta ?? {});
      return /"(swLat|swLng|neLat|neLng|lat|lng)"\s*:/.test(blob) || blob.includes('37.5') || blob.includes('126.9');
    });
    check(
      'P6/P5 정합 — 행동로그 어디에도 좌표 원본이 저장되지 않음(bbox 포함)',
      coordLeak.length === 0,
      `누출=${coordLeak.length}건 ${coordLeak.slice(0, 2).map((l) => `${l.action}:${JSON.stringify(l.meta)}`).join(' | ')}`,
    );
    check(
      'P6 bbox 조회의 MAP_ENTER 는 좌표 대신 regionId 축을 남김',
      allLogs.some((l) => l.action === 'MAP_ENTER' && l.regionId != null),
      `MAP_ENTER regionIds=${allLogs.filter((l) => l.action === 'MAP_ENTER').map((l) => l.regionId).join(',')}`,
    );
    await sleep(450);

    // ── 기존 무회귀 ──
    const legacySaves = await hit('/api/v1/saves', { token });
    check('무회귀 — 기존 GET /saves 정상(place 조인 유지)', Array.isArray(legacySaves.json) && legacySaves.json.length > 0 && 'place' in legacySaves.json[0], `count=${legacySaves.json?.length}`);
    const legacyBehavior = await hit('/api/v1/behaviors', { method: 'POST', token, body: { action: 'view', contentId: P_ATTRACTION } });
    check('무회귀 — 기존 POST /behaviors(소문자 액션) 정상', legacyBehavior.status === 201 && legacyBehavior.json?.logged === true, `status=${legacyBehavior.status}`);
    const newBehavior = await hit('/api/v1/behaviors', { method: 'POST', token, body: { action: 'MAP_MARKER_CLICK', contentId: P_ATTRACTION, categoryCode: 'ATTRACTION', regionId: 100 } });
    check('MAP-BE-014 신규 액션+축을 POST /behaviors 로도 적재 가능', newBehavior.status === 201, `status=${newBehavior.status}`);

    await prisma.trip.deleteMany({ where: { id: { in: tripIds } } });
  } finally {
    await app.close();
    for (const id of [USER, OTHER]) {
      await prisma.behaviorLog.deleteMany({ where: { userId: BigInt(id) } });
      await prisma.savedPlace.deleteMany({ where: { userId: BigInt(id) } });
      const trips = await prisma.trip.findMany({ where: { userId: BigInt(id) }, select: { id: true } });
      await prisma.tripItem.deleteMany({ where: { tripId: { in: trips.map((t) => t.id) } } });
      await prisma.trip.deleteMany({ where: { userId: BigInt(id) } });
      await prisma.user.deleteMany({ where: { id: BigInt(id) } });
    }
    await prisma.placeCache.deleteMany({ where: { contentId: { in: seedIds } } });
    await prisma.$disconnect();
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
