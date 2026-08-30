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
      create: { id: BigInt(id), email: `map-verify-${id}@test.local`, nickname: `지도검증${id}` },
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
