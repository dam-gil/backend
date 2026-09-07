/**
 * TR-DATA 여행기록 흡수 P2~P6 검증(2026-08-06) — 다이어리/기록 CRUD NestJS 모듈화가 실제로
 * 동작하는지 실 Nest HTTP 서버(main.ts 와 동일 부트스트랩)로 검증한다(재구현 아님).
 * 커버 범위: TR-BE-002(상태전이) · TR-DATA-002(지역 태깅, 존재하지 않는 regionId 무시) ·
 * TR-DATA-003(record order 자동부여) · TR-BE-009(완성된 여행 기록삭제 금지) ·
 * TR-BE-001(소프트삭제 — 삭제 후 본인에게도 404, feed 미노출) ·
 * TR-DATA-004(P3 — Media.tripItemId 배선: ready만 연결, 소유권/중복연결/kind불일치 거부,
 * 기록삭제 시 detach만 하고 Media row는 안 지움). Media는 presigned 플로우가 아니라 prisma로
 * 직접 시드(S3/업로드 자체는 이 검증 범위 밖 — MediaService 는 안 건드림).
 * TR-BE-005/006(P4 — PlaceCache 참조 300m 자동매칭 + 사용자확정 구분, 좌표 로그 마스킹).
 * PostGIS 경로 자체는 이 환경(PGlite, postgis 미지원)에서 못 태움 — hasPostgis()===false 를
 * 직접 확인해서 "폴백 경로가 실제로 돈다"는 것만 증명(PostGIS 경로는 갭#17로 실환경 검증 남김).
 * TR-BE-010/011/012(P5 — 표지 편집·장소별 꾸미기(원본 미디어와 분리 저장)·일자별 코스(day_number
 * 계산·위치 미확정 기록 제외·기록삭제 시 자동 재계산)).
 * TR-BE-013(P6 — 공개 공유, 비인증 /public/trips): 비공개·소프트삭제 여행이 공개 목록/상세로
 * 안 새는 것 명시 확인, 공개 상세의 미디어 presign도 공개 범위(=검증 통과한 여행) 내에서만 발생하는
 * 것 확인, 비인증 엔드포인트도 전역 AppThrottlerGuard(IP 기준)로 rate limit 되는 것 실측.
 * TR-BE-014(P6 — 멱등키): Idempotency-Key 헤더 재시도 시 동일 응답 재반환 + DB엔 실제로 1건만
 * (중복 기록 생성 안 됨), clientKey(헤더 없이 body만으로도) 재요청 시 unique(tripId,clientKey)로
 * DB레벨 dedup 실효 확인.
 * MP 흡수 P1(MP-BE-005/006/008/009/017 — 일자별 편집 캔버스): 저장 전 조회 시 빈 배열, autosave
 * 생성/정상갱신, 오래된 revision으로 저장 시도 시 409(EDITOR_STATE_CONFLICT + detail.serverRevision),
 * 동시 저장 경합 시 하나만 성공하고 나머지는 정확한 최신 revision을 담은 409(CAS가 실제로 원자적인지
 * 직접 경쟁시켜 확인), Idempotency-Key 재시도 시 동일 응답(재증가 안 됨), 완료된 다이어리는 저장
 * 차단(DIARY_COMPLETED) 후 editing으로 되돌리면 다시 저장 가능(Trip.status 매핑, 신규 필드 없음),
 * media crop은 원본과 분리 저장되고 재조회 시 그대로 복원.
 * MP 흡수 P2(MP-BE-003/013/014 — 목록·게시): 목록 8필드(id·coverThumbUrl·title·regionName·
 * startDate/endDate·editStatus·visibility·updatedAt) + editStatus 필터 + 정렬(updated/created,
 * Trip.updatedAt이 autosave에서도 touch되는 것까지) + 페이지네이션(total/hasNext) 정확성.
 * 원자적 게시(PATCH :id/publish): 참조 media(표지·기록·편집캔버스) 중 미ready 있으면 게시 전
 * 409(detail.issues에 원인), 이 경우 status/visibility/publishedAt 전부 무변경(트랜잭션 롤백 확인),
 * 꾸미기·편집캔버스가 아예 없어도 완료 가능(불필요한 필수조건 없음), 정상 게시는 status=completed+
 * visibility+publishedAt 한 번에 반영 + PUBLIC 게시만 feed/공개상세에 노출되는 것까지 확인.
 * 계정삭제(DELETE /api/v1/account) 실행까지 해서 신규 테이블(trip_daily_courses/
 * trip_item_decorations/idempotency_keys/diary_editor_states) 전부에 orphan이 안 남는 것도 직접
 * 확인(갭#14 패턴 재발 방지 — 이 검증은 스크립트 마지막에 실행되므로 TEST_USER 전체가 이후 소멸됨).
 *
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run trips:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('trips:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import * as jwt from 'jsonwebtoken';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { PlaceCacheService } from '../src/modules/places/place-cache.service';

// main.ts 부트스트랩을 안 거치므로 BigInt PK 직렬화 패치를 여기서도 동일하게 적용(안 하면 500)
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

const PORT = 3196; // engine(3198)·ratelimit(3199)·queue(3197) 과 안 겹치는 전용 포트
const BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}` });

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

// AppThrottlerGuard BURST_LIMIT=5/2000ms — 연속 쓰기 검증 구간에서 429에 안 걸리게 페이싱
function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tokenFor(userId: number): string {
  return jwt.sign({ sub: String(userId) }, process.env.JWT_SECRET!, { expiresIn: '10m' });
}

async function hit(path: string, opts: { token?: string; method?: string; body?: any; idempotencyKey?: string; xff?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body) headers['Content-Type'] = 'application/json';
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  if (opts.xff) headers['X-Forwarded-For'] = opts.xff;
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
  const TEST_USER = 90001;
  const REGION_ID = 'sido:verify-p2';
  const token = tokenFor(TEST_USER);

  // 사전조건: canonical Region 시드가 아직 없는 환경이라 태깅 검증용으로 하나 직접 준비
  await prisma.region.upsert({
    where: { id: REGION_ID },
    create: { id: REGION_ID, level: 'sido', name: 'P2검증지역' },
    update: {},
  });

  // 'debug' 포함 — P4 좌표마스킹 검증이 findNearbyForRecordMatch()의 debug 로그를 grep 해야 함
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log', 'debug'] });
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  try {
    // ── TR-DATA-002: 지역 태깅(존재 region 흡수, 존재하지 않는 건 조용히 무시) ──
    const create = await hit('/api/v1/trips', {
      method: 'POST',
      token,
      body: { title: 'P2 검증 여행', regionIds: [REGION_ID, 'no-such-region'] },
    });
    check('여행 생성 201', create.status === 201, `status=${create.status}`);
    check(
      '존재하는 regionId만 흡수, 없는 건 조용히 무시',
      JSON.stringify(create.json?.regionIds) === JSON.stringify([REGION_ID]),
      `regionIds=${JSON.stringify(create.json?.regionIds)}`,
    );
    const tripId = create.json.id;

    // ── TR-BE-002: 상태전이 — 허용 안 되는 전이는 409 ──
    const badTransition = await hit(`/api/v1/trips/${tripId}/status`, { method: 'PATCH', token, body: { status: 'completed' } });
    check('recording→completed 직접전이는 409', badTransition.status === 409, `status=${badTransition.status} code=${badTransition.json?.error?.code}`);
    check('표준 에러 포맷({error:{code,message,detail}})', 'code' in (badTransition.json?.error ?? {}) && 'detail' in (badTransition.json?.error ?? {}));

    const toEditing = await hit(`/api/v1/trips/${tripId}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    check('recording→editing 200', toEditing.status === 200 && toEditing.json.status === 'editing', `status=${toEditing.status} body.status=${toEditing.json?.status}`);

    // ── TR-DATA-003: record order 자동 부여 ──
    const item1 = await hit(`/api/v1/trips/${tripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: new Date().toISOString() } });
    const item2 = await hit(`/api/v1/trips/${tripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: new Date().toISOString() } });
    check('첫 기록 order=1', item1.json?.order === 1, `order=${item1.json?.order}`);
    check('두번째 기록 order=2', item2.json?.order === 2, `order=${item2.json?.order}`);

    // ── TR-BE-009: 완성된 여행은 기록 삭제 금지(409) ──
    await hit(`/api/v1/trips/${tripId}/status`, { method: 'PATCH', token, body: { status: 'completed' } });
    const blockedDelete = await hit(`/api/v1/trips/${tripId}/items/${item1.json.id}`, { method: 'DELETE', token });
    check('완성된 여행의 기록 삭제는 409', blockedDelete.status === 409, `status=${blockedDelete.status} code=${blockedDelete.json?.error?.code}`);

    // 편집 상태로 되돌리면 삭제 가능
    await hit(`/api/v1/trips/${tripId}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    const allowedDelete = await hit(`/api/v1/trips/${tripId}/items/${item1.json.id}`, { method: 'DELETE', token });
    check('편집 상태에서는 기록 삭제 200', allowedDelete.status === 200, `status=${allowedDelete.status}`);

    // ── TR-BE-001: 소프트 삭제 — 삭제 후 본인에게도 404, list에서도 제외 ──
    const del = await hit(`/api/v1/trips/${tripId}`, { method: 'DELETE', token });
    check('여행 삭제(소프트) 200', del.status === 200 && del.json?.deleted === true, `status=${del.status}`);

    const getAfterDelete = await hit(`/api/v1/trips/${tripId}`, { token });
    check('삭제된 여행은 본인에게도 404', getAfterDelete.status === 404, `status=${getAfterDelete.status}`);

    const list = await hit('/api/v1/trips', { token });
    check(
      '삭제된 여행은 목록에서 제외(MP-BE-003 — {items,total,hasNext} 응답형태)',
      Array.isArray(list.json?.items) && !list.json.items.some((t: any) => t.id === tripId),
      `itemIds=${list.json?.items?.map((t: any) => t.id)}`,
    );

    const rawTrip = await prisma.trip.findUnique({ where: { id: BigInt(tripId) } });
    check('DB엔 실제로 남아있음(하드삭제 아님) + isDeleted=true', rawTrip !== null && rawTrip.isDeleted === true, `isDeleted=${rawTrip?.isDeleted}`);

    // ── TR-DATA-004(P3): Media.tripItemId 배선 ──
    // BURST_LIMIT=5/2000ms — 위 검증에서 이미 여러 요청을 씀. 윈도우 리셋 대기 후 각 요청 사이도 페이싱.
    await sleep(2100);
    const OTHER_USER = 90002;
    const mediaTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'P3 미디어 검증용' } });
    const mediaTripId = mediaTrip.json.id;
    await sleep(450);

    const readyImage = await prisma.media.create({ data: { ownerId: BigInt(TEST_USER), mime: 'image/jpeg', storageKey: 'verify/ready-image', status: 'ready' } });
    const pendingImage = await prisma.media.create({ data: { ownerId: BigInt(TEST_USER), mime: 'image/jpeg', storageKey: 'verify/pending-image', status: 'pending' } });
    const otherUsersMedia = await prisma.media.create({ data: { ownerId: BigInt(OTHER_USER), mime: 'image/jpeg', storageKey: 'verify/other-image', status: 'ready' } });
    const readyVideo = await prisma.media.create({ data: { ownerId: BigInt(TEST_USER), mime: 'video/mp4', storageKey: 'verify/ready-video', status: 'ready' } });

    const notReady = await hit(`/api/v1/trips/${mediaTripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: new Date().toISOString(), mediaId: pendingImage.id } });
    check('pending 미디어 연결은 409 MEDIA_NOT_READY', notReady.status === 409 && notReady.json?.error?.code === 'MEDIA_NOT_READY', `status=${notReady.status} code=${notReady.json?.error?.code}`);
    await sleep(450);

    const notOwned = await hit(`/api/v1/trips/${mediaTripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: new Date().toISOString(), mediaId: otherUsersMedia.id } });
    check('남의 미디어 연결은 403 FORBIDDEN', notOwned.status === 403 && notOwned.json?.error?.code === 'FORBIDDEN', `status=${notOwned.status} code=${notOwned.json?.error?.code}`);
    await sleep(450);

    const kindMismatch = await hit(`/api/v1/trips/${mediaTripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: new Date().toISOString(), mediaId: readyVideo.id } });
    check('kind=photo인데 video 미디어면 400 MEDIA_KIND_MISMATCH', kindMismatch.status === 400 && kindMismatch.json?.error?.code === 'MEDIA_KIND_MISMATCH', `status=${kindMismatch.status} code=${kindMismatch.json?.error?.code}`);
    await sleep(450);

    const attached = await hit(`/api/v1/trips/${mediaTripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: new Date().toISOString(), mediaId: readyImage.id } });
    check('ready 미디어 정상 연결 201', attached.status === 201 && attached.json?.mediaId === String(readyImage.id), `status=${attached.status} mediaId=${attached.json?.mediaId}`);
    await sleep(450);

    const dupAttach = await hit(`/api/v1/trips/${mediaTripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: new Date().toISOString(), mediaId: readyImage.id } });
    check('이미 연결된 미디어 재연결은 409 MEDIA_ALREADY_ATTACHED', dupAttach.status === 409 && dupAttach.json?.error?.code === 'MEDIA_ALREADY_ATTACHED', `status=${dupAttach.status} code=${dupAttach.json?.error?.code}`);
    await sleep(2100);

    const mediaTimeline = await hit(`/api/v1/trips/${mediaTripId}`, { token });
    const timelineItem = mediaTimeline.json?.items?.find((i: any) => i.id === attached.json.id);
    check('타임라인 items에도 mediaId 노출', timelineItem?.mediaId === String(readyImage.id), `mediaId=${timelineItem?.mediaId}`);
    await sleep(450);

    const delItem = await hit(`/api/v1/trips/${mediaTripId}/items/${attached.json.id}`, { method: 'DELETE', token });
    check('기록 삭제 200', delItem.status === 200, `status=${delItem.status}`);

    const mediaAfterDetach = await prisma.media.findUnique({ where: { id: readyImage.id } });
    check('기록 삭제해도 Media row는 안 지워짐(detach만)', mediaAfterDetach !== null, `exists=${mediaAfterDetach !== null}`);
    check('Media.tripItemId는 null로 해제됨', mediaAfterDetach?.tripItemId === null, `tripItemId=${mediaAfterDetach?.tripItemId}`);

    await prisma.media.deleteMany({ where: { ownerId: { in: [BigInt(TEST_USER), BigInt(OTHER_USER)] } } });

    // ── TR-BE-005/006(P4): PlaceCache 300m 자동매칭 + 사용자확정 구분 + 좌표 로그 마스킹 ──
    await sleep(2100);

    const placeCache = app.get(PlaceCacheService);
    const usePostgis = await placeCache.hasPostgis();

    // 거리감각용 임의 기준점(대한민국 영역 밖, 다른 검증 스크립트가 심어둔 실좌표와 안 겹치게)
    const BASE_LAT = 37.556789; // AI-SRV-014 갭#4 원 검증과 동일한 정밀좌표 값을 재사용(마스킹 grep 대조용)
    const BASE_LNG = 127.987654;
    const NEAR_LAT = BASE_LAT + 0.0015; // 위도 1도≈111.32km → 0.0015도≈167m(300m 이내)
    const FAR_LAT = BASE_LAT + 0.004; // ≈445m(300m 밖)
    const NEAR_PLACE_ID = 'p4-verify-near';
    const FAR_PLACE_ID = 'p4-verify-far';

    await prisma.placeCache.upsert({
      where: { contentId: NEAR_PLACE_ID },
      create: { contentId: NEAR_PLACE_ID, source: 'tour', title: 'P4 근접 장소(≈167m)', lat: NEAR_LAT, lng: BASE_LNG },
      update: { lat: NEAR_LAT, lng: BASE_LNG },
    });
    await prisma.placeCache.upsert({
      where: { contentId: FAR_PLACE_ID },
      create: { contentId: FAR_PLACE_ID, source: 'tour', title: 'P4 먼 장소(≈445m)', lat: FAR_LAT, lng: BASE_LNG },
      update: { lat: FAR_LAT, lng: BASE_LNG },
    });

    // ── TR-BE-005 좌표매칭: **이 환경에서 실제로 타는 경로**를 검증한다 ────────────────
    // 예전에는 `usePostgis === false` 로 하드코딩돼 있었다 — 로컬이 PGlite 였던 시절의 잔재라
    // PostGIS 가 깔린 지금(로컬·운영 모두)은 환경 탓으로 항상 실패했다. 단언을 지우는 대신
    // capability 로 분기해서 **어느 환경에서 돌리든 그 환경이 실제로 타는 경로**를 검증한다.
    const [{ exists: postgisInDb }] = await prisma.$queryRaw<{ exists: boolean }[]>`
      SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname = 'postgis') AS "exists"
    `;
    // 감지 로직을 그대로 믿지 않고 DB 실제 상태와 교차검증한다(감지가 조용히 틀리면 아래 분기가 통째로 무의미해짐).
    check('PostGIS capability 감지가 DB 실제 상태와 일치', usePostgis === postgisInDb, `감지=${usePostgis} pg_extension=${postgisInDb}`);

    const matched = await placeCache.findNearbyForRecordMatch(BASE_LAT, BASE_LNG, 300, 10);
    const matchedIds = matched.map((m) => m.contentId);
    check(
      usePostgis
        ? '이 환경은 PostGIS 지원 → ST_DWithin 경로가 실제로 동작(300m 이내만 매칭)'
        : '이 환경은 PostGIS 미지원 → 폴백(JS haversine) 경로가 실제로 동작(300m 이내만 매칭)',
      matchedIds.includes(NEAR_PLACE_ID) && !matchedIds.includes(FAR_PLACE_ID),
      `경로=${usePostgis ? 'postgis' : 'haversine'} near=${matchedIds.includes(NEAR_PLACE_ID)} far=${matchedIds.includes(FAR_PLACE_ID)}`,
    );

    // 활성 경로와 별개로, **반대편 경로(JS haversine)도 같은 답을 내는지** 확인한다.
    // PostGIS 환경에서도 폴백 구현이 썩지 않게(PostGIS 쿼리 실패 시 이 경로로 떨어진다) 지키는 단언.
    const haversine = await placeCache.findNearby(BASE_LAT, BASE_LNG, 300, 10);
    const haversineIds = haversine.map((m) => m.contentId);
    check(
      '폴백(JS haversine) 구현도 동일한 판정을 낸다(PostGIS 쿼리 실패 시 떨어지는 경로)',
      haversineIds.includes(NEAR_PLACE_ID) && !haversineIds.includes(FAR_PLACE_ID),
      `near=${haversineIds.includes(NEAR_PLACE_ID)} far=${haversineIds.includes(FAR_PLACE_ID)}`,
    );

    const p4Trip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'P4 위치 검증용' } });
    const p4TripId = p4Trip.json.id;
    await sleep(450);

    // 기준점에서 addItem — 300m 이내인 near만 매칭돼야 함(far는 300m 밖이라 배제)
    const nearMatch = await hit(`/api/v1/trips/${p4TripId}/items`, {
      method: 'POST',
      token,
      body: { kind: 'photo', capturedAt: new Date().toISOString(), lat: BASE_LAT, lng: BASE_LNG },
    });
    check(
      '300m 이내 장소만 자동매칭(먼 장소 배제) — PlaceCache 참조',
      nearMatch.json?.placeContentId === NEAR_PLACE_ID,
      `placeContentId=${nearMatch.json?.placeContentId} dist=${nearMatch.json?.matchedPlace?.dist}`,
    );
    check(
      '매칭 거리가 300m 미만으로 보고됨',
      Number(nearMatch.json?.matchedPlace?.dist) < 300,
      `dist=${nearMatch.json?.matchedPlace?.dist}`,
    );
    await sleep(450);

    // near/far 둘 다에서 충분히 먼 좌표 — 자동매칭 결과 없어야 함
    const noMatch = await hit(`/api/v1/trips/${p4TripId}/items`, {
      method: 'POST',
      token,
      body: { kind: 'photo', capturedAt: new Date().toISOString(), lat: BASE_LAT + 1, lng: BASE_LNG + 1 },
    });
    check('300m 밖이면 자동매칭 없음(placeContentId=null)', noMatch.json?.placeContentId === null, `placeContentId=${noMatch.json?.placeContentId}`);
    await sleep(450);

    // TR-BE-006 — 사용자 직접 확정(자동매칭 결과=null인 기록에 far place를 수동 확정)
    const confirm = await hit(`/api/v1/trips/${p4TripId}/items/${noMatch.json.id}/location`, {
      method: 'PATCH',
      token,
      body: { placeContentId: FAR_PLACE_ID },
    });
    check('사용자 확정 200', confirm.status === 200, `status=${confirm.status}`);
    check('confirmedPlaceContentId 설정됨', confirm.json?.confirmedPlaceContentId === FAR_PLACE_ID, `confirmedPlaceContentId=${confirm.json?.confirmedPlaceContentId}`);
    check('isManuallyEdited=true', confirm.json?.isManuallyEdited === true, `isManuallyEdited=${confirm.json?.isManuallyEdited}`);
    check('자동매칭 결과(placeContentId)는 그대로 null(감사추적용, 확정과 별개)', confirm.json?.placeContentId === null, `placeContentId=${confirm.json?.placeContentId}`);

    await prisma.placeCache.deleteMany({ where: { contentId: { in: [NEAR_PLACE_ID, FAR_PLACE_ID] } } });

    console.log(
      // 이 문장 자체엔 정밀좌표 리터럴을 안 씀(grep 시 스크립트 자체 출력이 오탐되는 걸 방지)
      `\n[좌표마스킹 grep 안내] 이 실행 로그를 파일로 캡처해서, 위에서 addItem() 호출에 쓴 기준점 좌표(소수점 6자리)가 원문 그대로는 0건이고, record_location_match 로그엔 소수점 2자리 절삭값만 있는지 grep으로 대조할 것.`,
    );

    // ── TR-BE-010/011/012(P5): 표지·꾸미기·일자별 코스 ──
    await sleep(2100);
    const P5_PLACE_ID = 'p5-verify-place';
    await prisma.placeCache.upsert({
      where: { contentId: P5_PLACE_ID },
      create: { contentId: P5_PLACE_ID, source: 'tour', title: 'P5 코스 장소', lat: 37.5, lng: 127.5 },
      update: {},
    });

    const p5Trip = await hit('/api/v1/trips', {
      method: 'POST',
      token,
      body: { title: 'P5 검증용', startDate: '2026-08-01', endDate: '2026-08-03' },
    });
    const p5TripId = p5Trip.json.id;
    check('startDate 저장됨', String(p5Trip.json?.startDate ?? '').startsWith('2026-08-01'), `startDate=${p5Trip.json?.startDate}`);
    await sleep(450);

    // day1 기록(위치 미확정 상태로 생성 후 수동 확정) — capturedAt=시작일
    const day1Item = await hit(`/api/v1/trips/${p5TripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: '2026-08-01T10:00:00.000Z' } });
    await sleep(450);
    await hit(`/api/v1/trips/${p5TripId}/items/${day1Item.json.id}/location`, { method: 'PATCH', token, body: { placeContentId: P5_PLACE_ID } });
    await sleep(450);

    // day2 기록 — capturedAt=시작일+1일
    const day2Item = await hit(`/api/v1/trips/${p5TripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: '2026-08-02T10:00:00.000Z' } });
    await sleep(450);
    await hit(`/api/v1/trips/${p5TripId}/items/${day2Item.json.id}/location`, { method: 'PATCH', token, body: { placeContentId: P5_PLACE_ID } });
    await sleep(450);

    // 위치 미확정 기록 — 코스에서 제외돼야 함(추가만 하고 확정 안 함)
    await hit(`/api/v1/trips/${p5TripId}/items`, { method: 'POST', token, body: { kind: 'photo', capturedAt: '2026-08-01T11:00:00.000Z' } });
    await sleep(450);

    const daily = await hit(`/api/v1/trips/${p5TripId}/daily-course`, { token });
    const totalRows = Object.values(daily.json ?? {}).flat().length;
    check('day1 그룹에 1건', daily.json?.['1']?.length === 1, `day1=${JSON.stringify(daily.json?.['1'])}`);
    check('day2 그룹에 1건', daily.json?.['2']?.length === 1, `day2=${JSON.stringify(daily.json?.['2'])}`);
    check('위치 미확정 기록은 코스에서 제외(전체 2건만)', totalRows === 2, `total=${totalRows}`);
    check('place 스냅샷이 PlaceCache 참조로 채워짐', daily.json?.['1']?.[0]?.placeNameSnapshot === 'P5 코스 장소', `snapshot=${daily.json?.['1']?.[0]?.placeNameSnapshot}`);
    await sleep(450);

    const dayFilter = await hit(`/api/v1/trips/${p5TripId}/daily-course?day=1`, { token });
    check('day 쿼리 파라미터로 해당 일자만 필터', Object.keys(dayFilter.json ?? {}).join(',') === '1', `keys=${Object.keys(dayFilter.json ?? {})}`);
    await sleep(450);

    // TR-BE-011: 장소별 꾸미기(원본 미디어와 분리 저장)
    const decoBefore = await hit(`/api/v1/trips/${p5TripId}/items/${day1Item.json.id}/decoration`, { token });
    check('꾸민 적 없으면 null', decoBefore.json === null, `deco=${JSON.stringify(decoBefore.json)}`);
    await sleep(450);

    const decoSet = await hit(`/api/v1/trips/${p5TripId}/items/${day1Item.json.id}/decoration`, {
      method: 'PUT',
      token,
      body: { textContent: '여기 좋았다', font: 'Pretendard', stickerLayout: { x: 10, y: 20 } },
    });
    check('꾸미기 저장 200', decoSet.status === 200 && decoSet.json?.textContent === '여기 좋았다', `status=${decoSet.status}`);
    await sleep(450);

    const decoGet = await hit(`/api/v1/trips/${p5TripId}/items/${day1Item.json.id}/decoration`, { token });
    check(
      '꾸미기 재조회 시 그대로 복원(재진입 편집 상태 복원)',
      decoGet.json?.textContent === '여기 좋았다' && decoGet.json?.stickerLayout?.x === 10,
      `deco=${JSON.stringify(decoGet.json)}`,
    );
    await sleep(450);

    // TR-BE-010: 표지(coverMediaId 기존 필드 재사용 + 신규 꾸미기 필드)
    const coverMedia = await prisma.media.create({ data: { ownerId: BigInt(TEST_USER), mime: 'image/jpeg', storageKey: 'verify/cover', status: 'ready' } });
    const coverSet = await hit(`/api/v1/trips/${p5TripId}/cover`, {
      method: 'PUT',
      token,
      body: { coverMediaId: coverMedia.id, titleFont: 'Gothic', stickerLayout: { theme: 'dark' } },
    });
    check('표지 저장 200 + coverMediaId 반영', coverSet.status === 200 && coverSet.json?.coverMediaId === String(coverMedia.id), `status=${coverSet.status}`);
    check('표지 폰트 반영됨', coverSet.json?.coverTitleFont === 'Gothic', `coverTitleFont=${coverSet.json?.coverTitleFont}`);
    await sleep(450);

    // 기록 삭제 시 코스 자동 재계산 확인(day2 삭제 → day2 그룹 사라짐)
    const delDay2 = await hit(`/api/v1/trips/${p5TripId}/items/${day2Item.json.id}`, { method: 'DELETE', token });
    check('day2 기록 삭제 200', delDay2.status === 200, `status=${delDay2.status}`);
    await sleep(450);
    const dailyAfterDelete = await hit(`/api/v1/trips/${p5TripId}/daily-course`, { token });
    check('기록 삭제 후 코스 재계산됨(day2 그룹 사라짐)', dailyAfterDelete.json?.['2'] === undefined, `keys=${Object.keys(dailyAfterDelete.json ?? {})}`);
    await sleep(450);

    // ── TR-BE-013(P6): 공개 공유 — 비공개/삭제 여행·미디어가 비인증 경로로 안 새는지 ──
    await sleep(2100);

    const privateTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'P6 비공개 검증용', visibility: 'private' } });
    await sleep(450);
    const publicViewOfPrivate = await hit(`/api/v1/public/trips/${privateTrip.json.id}`); // 토큰 없음(비인증)
    check('비공개 여행은 공개 상세에서 404', publicViewOfPrivate.status === 404, `status=${publicViewOfPrivate.status}`);
    await sleep(450);

    const publicTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'P6 공개 검증용', visibility: 'public' } });
    const publicTripId = publicTrip.json.id;
    await sleep(450);
    const publicMedia = await prisma.media.create({ data: { ownerId: BigInt(TEST_USER), mime: 'image/jpeg', storageKey: 'verify/public-item', status: 'ready' } });
    const publicItem = await hit(`/api/v1/trips/${publicTripId}/items`, {
      method: 'POST',
      token,
      body: { kind: 'photo', capturedAt: new Date().toISOString(), mediaId: publicMedia.id },
    });
    await sleep(450);

    // 2026-09-07 — 공개 조회는 이제 status='completed' 까지 본다(임시저장 다이어리 노출 차단).
    // 예전에는 생성 시 visibility='public' 만 주면 status=recording 인 채로 공개 목록·상세에
    // 나왔고, 이 테스트가 그 동작을 통과시키고 있었다. 정식 완성 경로(publish)로 완료시킨다.
    // 상태머신이 recording → editing → completed 라 publish 전에 end()로 기록을 종료한다.
    await hit(`/api/v1/trips/${publicTripId}/end`, { method: 'PATCH', token });
    await sleep(450);
    const publishForShare = await hit(`/api/v1/trips/${publicTripId}/publish`, {
      method: 'PATCH',
      token,
      body: { visibility: 'public' },
    });
    check('공개 공유 전 게시(publish)로 completed 전이', publishForShare.status === 200, `status=${publishForShare.status} body=${JSON.stringify(publishForShare.json).slice(0, 160)}`);
    await sleep(450);

    const publicDetail = await hit(`/api/v1/public/trips/${publicTripId}`); // 비인증
    check('공개 여행 상세는 비인증으로도 200', publicDetail.status === 200, `status=${publicDetail.status}`);
    const publicMediaUrl = publicDetail.json?.items?.find((i: any) => i.id === publicItem.json.id)?.mediaUrl;
    check('공개 상세에 미디어 presign URL 노출됨(공개 범위 내에서만 presign)', typeof publicMediaUrl === 'string' && publicMediaUrl.length > 0, `mediaUrl=${publicMediaUrl}`);
    await sleep(450);

    const publicList = await hit('/api/v1/public/trips'); // 비인증
    check('공개 목록에 공개 여행 포함', publicList.json?.items?.some((t: any) => t.id === publicTripId), `ids=${publicList.json?.items?.map((t: any) => t.id)}`);
    check('공개 목록에 비공개 여행은 없음', !publicList.json?.items?.some((t: any) => t.id === privateTrip.json.id), `privateId=${privateTrip.json.id} listIds=${publicList.json?.items?.map((t: any) => t.id)}`);
    await sleep(450);

    const deletedPublicTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'P6 삭제될 공개 여행', visibility: 'public' } });
    await sleep(450);
    await hit(`/api/v1/trips/${deletedPublicTrip.json.id}`, { method: 'DELETE', token });
    await sleep(450);
    const publicViewOfDeleted = await hit(`/api/v1/public/trips/${deletedPublicTrip.json.id}`);
    check('소프트삭제된 공개 여행은 공개 상세에서 404', publicViewOfDeleted.status === 404, `status=${publicViewOfDeleted.status}`);
    const publicListAfterDelete = await hit('/api/v1/public/trips');
    check('삭제된 여행은 공개 목록에서도 제외', !publicListAfterDelete.json?.items?.some((t: any) => t.id === deletedPublicTrip.json.id), `deletedId=${deletedPublicTrip.json.id}`);
    await sleep(2100);

    // 공개 엔드포인트도 전역 AppThrottlerGuard(비인증 → IP 기준)로 자동 적용되는지 실측(남용 방지)
    const burstStatuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await hit('/api/v1/public/trips', { xff: 'p6-public-burst-verify' });
      burstStatuses.push(r.status);
    }
    check('비인증 공개 엔드포인트도 rate limit 적용됨(연속 6회 중 429 발생)', burstStatuses.includes(429), `statuses=${burstStatuses.join(',')}`);
    await sleep(2100);

    // ── TR-BE-014(P6): 멱등키 — Idempotency-Key 헤더 + clientKey DB레벨 dedup ──
    const idemTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'P6 멱등 검증용' } });
    const idemTripId = idemTrip.json.id;
    await sleep(450);

    const idemKey = `verify-idem-${Date.now()}`;
    const idemFirst = await hit(`/api/v1/trips/${idemTripId}/items`, {
      method: 'POST',
      token,
      idempotencyKey: idemKey,
      body: { kind: 'photo', capturedAt: new Date().toISOString() },
    });
    await sleep(450);
    const idemRetry = await hit(`/api/v1/trips/${idemTripId}/items`, {
      method: 'POST',
      token,
      idempotencyKey: idemKey,
      body: { kind: 'photo', capturedAt: new Date().toISOString() },
    });
    check('Idempotency-Key 재시도 시 동일 응답(첫 결과 재반환)', idemRetry.json?.id === idemFirst.json?.id, `first=${idemFirst.json?.id} retry=${idemRetry.json?.id}`);
    await sleep(450);
    const itemsAfterIdemRetry = await prisma.tripItem.findMany({ where: { tripId: BigInt(idemTripId) } });
    check('Idempotency-Key 재시도로 실제 중복 기록 생성 안 됨(DB엔 1건)', itemsAfterIdemRetry.length === 1, `count=${itemsAfterIdemRetry.length}`);
    await sleep(450);

    const clientKeyVal = `verify-ck-${Date.now()}`;
    const ckFirst = await hit(`/api/v1/trips/${idemTripId}/items`, {
      method: 'POST',
      token,
      body: { kind: 'photo', capturedAt: new Date().toISOString(), clientKey: clientKeyVal },
    });
    await sleep(450);
    const ckRetry = await hit(`/api/v1/trips/${idemTripId}/items`, {
      method: 'POST',
      token,
      body: { kind: 'photo', capturedAt: new Date().toISOString(), clientKey: clientKeyVal },
    });
    check('clientKey(헤더 없이 body만) 재요청도 동일 기록 반환', ckRetry.json?.id === ckFirst.json?.id, `first=${ckFirst.json?.id} retry=${ckRetry.json?.id}`);
    await sleep(450);
    const itemsWithClientKey = await prisma.tripItem.findMany({ where: { tripId: BigInt(idemTripId), clientKey: clientKeyVal } });
    check('clientKey 기준 DB에도 정확히 1건만(unique 제약 실효)', itemsWithClientKey.length === 1, `count=${itemsWithClientKey.length}`);
    await sleep(450);

    // ── MP 흡수 P1(MP-BE-005/006/008/009/017): 일자별 편집 캔버스 ──
    await sleep(2100);
    const editorTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'P1 편집캔버스 검증용' } });
    const editorTripId = editorTrip.json.id;
    await sleep(450);
    await hit(`/api/v1/trips/${editorTripId}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    await sleep(450);

    // MP-BE-005: 저장 전 조회는 빈 배열 + editStatus=DRAFT(Trip.status=editing 매핑, 신규 필드 아님)
    const editorEmpty = await hit(`/api/v1/trips/${editorTripId}/editor`, { token });
    check(
      '편집 캔버스 저장 전 조회는 days=[] + editStatus=DRAFT',
      editorEmpty.status === 200 && editorEmpty.json?.editStatus === 'DRAFT' && Array.isArray(editorEmpty.json?.days) && editorEmpty.json.days.length === 0,
      `body=${JSON.stringify(editorEmpty.json)}`,
    );
    await sleep(450);

    // MP-BE-008: TEXT/STICKER/IMAGE 객체가 한 캔버스에 자유배치(확장 가능 스키마)
    const day1Objects = [
      { objectId: 'o1', objectType: 'TEXT', x: 0, y: 0, width: 100, height: 40, rotation: 0, layer: 1, text: '1일차', fontFamily: 'Pretendard', fontSize: 24, align: 'left' },
      { objectId: 'o2', objectType: 'STICKER', x: 50, y: 50, width: 30, height: 30, rotation: 15, layer: 2, stickerId: 'heart' },
    ];
    const autosave1 = await hit(`/api/v1/trips/${editorTripId}/editor/autosave`, {
      method: 'POST',
      token,
      body: { dayNumber: 1, revision: 0, editorState: { objects: day1Objects } },
    });
    check('MP-BE-006 최초 autosave 201/200 + revision=1', autosave1.status === 200 && autosave1.json?.revision === 1, `status=${autosave1.status} body=${JSON.stringify(autosave1.json)}`);
    await sleep(450);

    const editorAfterSave = await hit(`/api/v1/trips/${editorTripId}/editor`, { token });
    const savedDay1 = editorAfterSave.json?.days?.find((d: any) => d.dayNumber === 1);
    check(
      'MP-BE-005 재조회 시 TEXT/STICKER 객체 그대로 복원',
      savedDay1?.editorState?.objects?.length === 2 && savedDay1.editorState.objects[0].objectType === 'TEXT' && savedDay1.editorState.objects[1].objectType === 'STICKER',
      `days=${JSON.stringify(editorAfterSave.json?.days)}`,
    );
    await sleep(450);

    // MP-BE-006/017: 정확한 revision으로 재저장 → 성공(revision 증가)
    const autosave2 = await hit(`/api/v1/trips/${editorTripId}/editor/autosave`, {
      method: 'POST',
      token,
      body: { dayNumber: 1, revision: 1, editorState: { objects: [{ ...day1Objects[0], text: '1일차 수정' }] } },
    });
    check('정확한 revision으로 재저장 성공 + revision=2', autosave2.status === 200 && autosave2.json?.revision === 2, `status=${autosave2.status} body=${JSON.stringify(autosave2.json)}`);
    await sleep(450);

    // MP-BE-017: 오래된 revision(=1, 서버는 이미 2)으로 저장 시도 → 409 + detail.serverRevision
    const staleRevision = await hit(`/api/v1/trips/${editorTripId}/editor/autosave`, {
      method: 'POST',
      token,
      body: { dayNumber: 1, revision: 1, editorState: { objects: day1Objects } },
    });
    check(
      '오래된 revision 저장 시도는 409 EDITOR_STATE_CONFLICT + serverRevision=2',
      staleRevision.status === 409 && staleRevision.json?.error?.code === 'EDITOR_STATE_CONFLICT' && staleRevision.json?.error?.detail?.serverRevision === 2,
      `status=${staleRevision.status} error=${JSON.stringify(staleRevision.json?.error)}`,
    );
    await sleep(450);

    // MP-BE-006: Idempotency-Key 재시도 시 동일 응답(재증가 안 됨) — IdempotencyInterceptor 재사용 확인
    const editorIdemKey = `verify-editor-idem-${Date.now()}`;
    const idemAutosaveFirst = await hit(`/api/v1/trips/${editorTripId}/editor/autosave`, {
      method: 'POST',
      token,
      idempotencyKey: editorIdemKey,
      body: { dayNumber: 1, revision: 2, editorState: { objects: day1Objects } },
    });
    await sleep(450);
    const idemAutosaveRetry = await hit(`/api/v1/trips/${editorTripId}/editor/autosave`, {
      method: 'POST',
      token,
      idempotencyKey: editorIdemKey,
      body: { dayNumber: 1, revision: 2, editorState: { objects: day1Objects } },
    });
    check(
      'autosave Idempotency-Key 재시도 시 동일 응답(revision 재증가 안 됨)',
      idemAutosaveRetry.json?.revision === idemAutosaveFirst.json?.revision,
      `first=${idemAutosaveFirst.json?.revision} retry=${idemAutosaveRetry.json?.revision}`,
    );
    await sleep(450);
    const revisionAfterIdemRetry = idemAutosaveFirst.json?.revision; // 지금 서버의 실제 revision(=3)

    // MP-BE-017: 동시 저장 경합 — CAS가 실제로 원자적인지 두 요청을 동시에 발사해 확인.
    // 하나만 성공(200, revision+1)하고 나머지는 409 + 그 "이긴 쪽"의 새 revision을 정확히 담아야 함.
    await sleep(2100);
    const [raceA, raceB] = await Promise.all([
      hit(`/api/v1/trips/${editorTripId}/editor/autosave`, {
        method: 'POST',
        token,
        body: { dayNumber: 1, revision: revisionAfterIdemRetry, editorState: { objects: [{ ...day1Objects[0], text: 'race-A' }] } },
      }),
      hit(`/api/v1/trips/${editorTripId}/editor/autosave`, {
        method: 'POST',
        token,
        body: { dayNumber: 1, revision: revisionAfterIdemRetry, editorState: { objects: [{ ...day1Objects[0], text: 'race-B' }] } },
      }),
    ]);
    const raceResults = [raceA, raceB];
    const raceWinners = raceResults.filter((r) => r.status === 200);
    const raceLosers = raceResults.filter((r) => r.status === 409);
    check('동시 저장 경합 시 정확히 하나만 성공(CAS 원자성)', raceWinners.length === 1 && raceLosers.length === 1, `statuses=${raceResults.map((r) => r.status).join(',')}`);
    if (raceWinners.length === 1 && raceLosers.length === 1) {
      check(
        '패자의 409 detail.serverRevision이 승자의 새 revision과 정확히 일치',
        raceLosers[0].json?.error?.detail?.serverRevision === raceWinners[0].json?.revision,
        `loserServerRevision=${raceLosers[0].json?.error?.detail?.serverRevision} winnerRevision=${raceWinners[0].json?.revision}`,
      );
    }
    await sleep(2100);

    // MP-BE-017: 완료된 다이어리는 저장 차단(Trip.status=completed 매핑, DIARY_COMPLETED) → editing 복귀 시 재허용
    const currentRevision = raceWinners.length === 1 ? raceWinners[0].json.revision : revisionAfterIdemRetry;
    await hit(`/api/v1/trips/${editorTripId}/status`, { method: 'PATCH', token, body: { status: 'completed' } });
    await sleep(450);
    const blockedByCompleted = await hit(`/api/v1/trips/${editorTripId}/editor/autosave`, {
      method: 'POST',
      token,
      body: { dayNumber: 1, revision: currentRevision, editorState: { objects: day1Objects } },
    });
    check(
      '완료된 다이어리는 autosave 409 DIARY_COMPLETED',
      blockedByCompleted.status === 409 && blockedByCompleted.json?.error?.code === 'DIARY_COMPLETED',
      `status=${blockedByCompleted.status} error=${JSON.stringify(blockedByCompleted.json?.error)}`,
    );
    await sleep(450);
    const editorStatusWhenCompleted = await hit(`/api/v1/trips/${editorTripId}/editor`, { token });
    check('완료 상태에선 editStatus=COMPLETED로 매핑', editorStatusWhenCompleted.json?.editStatus === 'COMPLETED', `editStatus=${editorStatusWhenCompleted.json?.editStatus}`);
    await sleep(450);

    await hit(`/api/v1/trips/${editorTripId}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    await sleep(450);
    const unblockedAfterReopen = await hit(`/api/v1/trips/${editorTripId}/editor/autosave`, {
      method: 'POST',
      token,
      body: { dayNumber: 1, revision: currentRevision, editorState: { objects: day1Objects } },
    });
    check('editing으로 재전환하면 autosave 다시 허용(신규 필드 없이 Trip.status만으로 매핑)', unblockedAfterReopen.status === 200, `status=${unblockedAfterReopen.status}`);
    await sleep(450);

    // MP-BE-009: crop은 원본과 분리 저장, 재조회 시 그대로 복원, 원본(storageKey)은 불변
    const cropMedia = await prisma.media.create({ data: { ownerId: BigInt(TEST_USER), mime: 'image/jpeg', storageKey: 'verify/crop-original', status: 'ready' } });
    const cropSet = await hit(`/api/v1/media/${cropMedia.id}/crop`, {
      method: 'PATCH',
      token,
      body: { x: 0.1, y: 0.2, width: 0.6, height: 0.6, scale: 1.5, rotation: 90 },
    });
    check('crop 저장 200 + 값 반영', cropSet.status === 200 && cropSet.json?.cropData?.scale === 1.5, `status=${cropSet.status} body=${JSON.stringify(cropSet.json)}`);
    await sleep(450);

    const cropGet = await hit(`/api/v1/media/${cropMedia.id}`, { token });
    check(
      'crop 재조회 시 그대로 복원',
      cropGet.json?.cropData?.x === 0.1 && cropGet.json?.cropData?.rotation === 90,
      `cropData=${JSON.stringify(cropGet.json?.cropData)}`,
    );
    const cropMediaRow = await prisma.media.findUnique({ where: { id: cropMedia.id } });
    check('crop 저장 후에도 원본 storageKey 불변', cropMediaRow?.storageKey === 'verify/crop-original', `storageKey=${cropMediaRow?.storageKey}`);
    await sleep(450);

    // ── MP 흡수 P2(MP-BE-003): 목록 필터·정렬·페이지네이션 ──
    await sleep(2100);
    const listTripA = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'MP2 목록 A(서울)' } });
    await sleep(450);
    const listTripB = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'MP2 목록 B(부산, 완료)' } });
    await sleep(450);
    const listTripC = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'MP2 목록 C(지역없음)' } });
    await sleep(450);

    // areaCode는 API로 노출된 필드가 아님(AI-DATA 태깅 파이프라인이 채우는 값) — 시드만 직접 prisma로
    await prisma.trip.update({ where: { id: BigInt(listTripA.json.id) }, data: { areaCode: 1 } }); // 서울특별시
    await prisma.trip.update({ where: { id: BigInt(listTripB.json.id) }, data: { areaCode: 6 } }); // 부산광역시
    await sleep(450);

    // 대표이미지: setCover()로 실제 API 경로 태워 coverThumbUrl 파생 확인
    const listCoverMedia = await prisma.media.create({
      data: { ownerId: BigInt(TEST_USER), mime: 'image/jpeg', storageKey: 'verify/list-cover-original', thumbKey: 'verify/list-cover-thumb', status: 'ready' },
    });
    await hit(`/api/v1/trips/${listTripA.json.id}/cover`, { method: 'PUT', token, body: { coverMediaId: listCoverMedia.id } });
    await sleep(450);

    // B는 완료로 전환(editStatus=COMPLETED 필터/표기 확인용) — 이 changeStatus 호출은 게시(014)와 무관한 별도 경로
    await hit(`/api/v1/trips/${listTripB.json.id}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    await sleep(450);
    await hit(`/api/v1/trips/${listTripB.json.id}/status`, { method: 'PATCH', token, body: { status: 'completed' } });
    await sleep(450);

    // A를 나중에 제목 수정 → updatedAt이 B/C보다 최신이 되게(정렬 검증용, createdAt 순서는 A가 가장 오래됨)
    await hit(`/api/v1/trips/${listTripA.json.id}`, { method: 'PUT', token, body: { title: 'MP2 목록 A(수정됨)' } });
    await sleep(450);

    const listDefault = await hit('/api/v1/trips?pageSize=100', { token });
    const listA = listDefault.json?.items?.find((t: any) => t.id === listTripA.json.id);
    check(
      'MP-BE-003 8필드 반환(id/coverThumbUrl/title/regionName/startDate/endDate/editStatus/visibility) + updatedAt',
      listA &&
        'id' in listA &&
        'coverThumbUrl' in listA &&
        'title' in listA &&
        'regionName' in listA &&
        'startDate' in listA &&
        'endDate' in listA &&
        'editStatus' in listA &&
        'visibility' in listA &&
        'updatedAt' in listA,
      `listA=${JSON.stringify(listA)}`,
    );
    check('regionName이 SIDO_SEED 매핑값(서울특별시)', listA?.regionName === '서울특별시', `regionName=${listA?.regionName}`);
    check('regionName 없는 트립은 null(C)', listDefault.json?.items?.find((t: any) => t.id === listTripC.json.id)?.regionName === null);
    check('coverThumbUrl presign됨(thumbKey 기반)', typeof listA?.coverThumbUrl === 'string' && listA.coverThumbUrl.includes('list-cover-thumb'), `coverThumbUrl=${listA?.coverThumbUrl}`);
    await sleep(450);

    const listDraftOnly = await hit('/api/v1/trips?editStatus=DRAFT&pageSize=100', { token });
    check(
      'editStatus=DRAFT 필터 — 완료된 B는 제외',
      listDraftOnly.json?.items?.some((t: any) => t.id === listTripA.json.id) && !listDraftOnly.json?.items?.some((t: any) => t.id === listTripB.json.id),
      `ids=${listDraftOnly.json?.items?.map((t: any) => t.id)}`,
    );
    const listCompletedOnly = await hit('/api/v1/trips?editStatus=COMPLETED&pageSize=100', { token });
    check(
      'editStatus=COMPLETED 필터 — B만 포함, A/C 제외',
      listCompletedOnly.json?.items?.some((t: any) => t.id === listTripB.json.id) && !listCompletedOnly.json?.items?.some((t: any) => t.id === listTripA.json.id),
      `ids=${listCompletedOnly.json?.items?.map((t: any) => t.id)}`,
    );
    await sleep(450);

    const listSortUpdated = await hit('/api/v1/trips?sort=updated&pageSize=100', { token });
    const listSortCreated = await hit('/api/v1/trips?sort=created&pageSize=100', { token });
    const idxAUpdated = listSortUpdated.json?.items?.findIndex((t: any) => t.id === listTripA.json.id);
    const idxCUpdated = listSortUpdated.json?.items?.findIndex((t: any) => t.id === listTripC.json.id);
    const idxACreated = listSortCreated.json?.items?.findIndex((t: any) => t.id === listTripA.json.id);
    const idxCCreated = listSortCreated.json?.items?.findIndex((t: any) => t.id === listTripC.json.id);
    check('sort=updated — 나중에 수정한 A가 C보다 앞', idxAUpdated < idxCUpdated, `idxA=${idxAUpdated} idxC=${idxCUpdated}`);
    check('sort=created — 나중에 만든 C가 A보다 앞(A가 가장 오래전 생성)', idxCCreated < idxACreated, `idxA=${idxACreated} idxC=${idxCCreated}`);
    await sleep(2100); // BURST_LIMIT=5/2000ms — 위에서 이미 GET /trips 5연속(listDefault~listSortCreated) 소모, 윈도우 리셋

    const listPage1 = await hit('/api/v1/trips?pageSize=1&page=1', { token });
    check('페이지네이션 pageSize=1 → items 1건', listPage1.json?.items?.length === 1, `count=${listPage1.json?.items?.length}`);
    check('페이지네이션 total이 실제 총계 이상(pageSize=100으로 받은 개수 이하 아님)', listPage1.json?.total >= 3, `total=${listPage1.json?.total}`);
    check('페이지네이션 hasNext=true(더 있음)', listPage1.json?.hasNext === true, `hasNext=${listPage1.json?.hasNext}`);
    const lastPage = Math.ceil(listPage1.json.total / 1);
    const listLastPage = await hit(`/api/v1/trips?pageSize=1&page=${lastPage}`, { token });
    check('마지막 페이지는 hasNext=false', listLastPage.json?.hasNext === false, `hasNext=${listLastPage.json?.hasNext} page=${lastPage}`);
    await sleep(450);

    // ── MP 흡수 P2(MP-BE-013/014): 원자적 게시(검증+상태전이) ──
    const publishTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'MP2 게시 검증용' } });
    const publishTripId = publishTrip.json.id;
    await sleep(450);
    await hit(`/api/v1/trips/${publishTripId}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    await sleep(450);

    // 아직 encoding 상태인(미ready) 미디어를 표지로 지정 — PUT :id/cover 자체가 이미 ready만 허용해서
    // (setCover() 의 기존 가드) API로는 이 상태를 못 만듦 → 013 검증이 실제로 방어하는 상황(정상
    // 흐름에선 발생 안 하지만, 방어적 검증이 진짜 동작하는지 확인하려면) 직접 prisma로 시드해야 함.
    const notReadyMedia = await prisma.media.create({ data: { ownerId: BigInt(TEST_USER), mime: 'image/jpeg', storageKey: 'verify/publish-not-ready', status: 'encoding' } });
    await prisma.trip.update({ where: { id: BigInt(publishTripId) }, data: { coverMediaId: notReadyMedia.id } });
    await sleep(450);

    const publishBlocked = await hit(`/api/v1/trips/${publishTripId}/publish`, { method: 'PATCH', token, body: { visibility: 'public' } });
    check(
      'MP-BE-013 미ready 미디어 참조 시 게시 차단(409 + 원인 명시)',
      publishBlocked.status === 409 &&
        publishBlocked.json?.error?.code === 'PUBLISH_VALIDATION_FAILED' &&
        publishBlocked.json?.error?.detail?.issues?.some((i: any) => i.type === 'MEDIA_NOT_READY' && i.context === 'cover'),
      `status=${publishBlocked.status} error=${JSON.stringify(publishBlocked.json?.error)}`,
    );
    await sleep(450);

    const tripAfterBlockedPublish = await prisma.trip.findUnique({ where: { id: BigInt(publishTripId) } });
    check(
      'MP-BE-014 게시 실패 시 status/visibility/publishedAt 전부 무변경(롤백)',
      tripAfterBlockedPublish?.status === 'editing' && tripAfterBlockedPublish?.visibility === 'private' && tripAfterBlockedPublish?.publishedAt === null,
      `status=${tripAfterBlockedPublish?.status} visibility=${tripAfterBlockedPublish?.visibility} publishedAt=${tripAfterBlockedPublish?.publishedAt}`,
    );
    await sleep(450);

    // 별도 트립(표지·꾸미기·편집캔버스 전혀 없음)으로 정상 게시 경로 — "꾸미기 없어도 완료 가능" 동시 증명.
    // setCover({})는 coverMediaId 생략 시 기존 값을 안 지우므로(existing 로직) 위 트립 재사용 안 함.
    const publishOkTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'MP2 게시 정상(꾸미기 없음)' } });
    const publishOkTripId = publishOkTrip.json.id;
    await sleep(450);
    await hit(`/api/v1/trips/${publishOkTripId}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    await sleep(450);
    const publishOk = await hit(`/api/v1/trips/${publishOkTripId}/publish`, { method: 'PATCH', token, body: { visibility: 'public' } });
    check(
      'MP-BE-013 정상(참조 미디어 없음) — 편집캔버스·꾸미기 없어도 게시 통과',
      publishOk.status === 200 && publishOk.json?.status === 'completed' && publishOk.json?.visibility === 'public',
      `status=${publishOk.status} body=${JSON.stringify(publishOk.json)}`,
    );
    check('MP-BE-014 게시 성공 시 publishedAt 반영(PUBLIC)', typeof publishOk.json?.publishedAt === 'string', `publishedAt=${publishOk.json?.publishedAt}`);
    await sleep(450);

    const publishedFeedCheck = await hit(`/api/v1/public/trips/${publishOkTripId}`); // 비인증
    check('MP-BE-014 게시(PUBLIC) 후 공개 상세로 노출(feed 정합)', publishedFeedCheck.status === 200, `status=${publishedFeedCheck.status}`);
    await sleep(450);

    // PRIVATE 게시 — feed/공개상세에 안 노출되는 것까지 확인
    const publishPrivateTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'MP2 비공개 게시 검증용' } });
    await sleep(450);
    await hit(`/api/v1/trips/${publishPrivateTrip.json.id}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    await sleep(450);
    const publishPrivateOk = await hit(`/api/v1/trips/${publishPrivateTrip.json.id}/publish`, { method: 'PATCH', token, body: { visibility: 'private' } });
    check(
      'PRIVATE 게시도 원자적으로 completed+visibility 반영',
      publishPrivateOk.status === 200 && publishPrivateOk.json?.status === 'completed' && publishPrivateOk.json?.visibility === 'private',
      `status=${publishPrivateOk.status} body=${JSON.stringify(publishPrivateOk.json)}`,
    );
    await sleep(450);
    const publishPrivateFeedCheck = await hit(`/api/v1/public/trips/${publishPrivateTrip.json.id}`);
    check('PRIVATE 게시는 공개 상세에서 404(feed 정합)', publishPrivateFeedCheck.status === 404, `status=${publishPrivateFeedCheck.status}`);
    await sleep(450);

    // ── MP 흡수 P3(MP-BE-004): end() 멱등 status 전이 ──
    const endTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'MP3 종료전이 검증용' } });
    const endTripId = endTrip.json.id;
    await sleep(450);
    check('생성 직후 status=recording', endTrip.json?.status === 'recording', `status=${endTrip.json?.status}`);

    const endFirst = await hit(`/api/v1/trips/${endTripId}/end`, { method: 'PATCH', token });
    check(
      'MP-BE-004 end() → recording에서 editing으로 전이 + endedAt 기록',
      endFirst.status === 200 && endFirst.json?.status === 'editing' && typeof endFirst.json?.endedAt === 'string',
      `status=${endFirst.status} body.status=${endFirst.json?.status} endedAt=${endFirst.json?.endedAt}`,
    );
    check('DRAFT(editing) 전환 후에도 visibility는 기본 private 그대로', endFirst.json?.visibility === 'private', `visibility=${endFirst.json?.visibility}`);
    await sleep(450);

    const endSecond = await hit(`/api/v1/trips/${endTripId}/end`, { method: 'PATCH', token });
    check('end() 재호출은 멱등 — status=editing 그대로 유지', endSecond.status === 200 && endSecond.json?.status === 'editing', `status=${endSecond.json?.status}`);
    await sleep(450);

    // completed 상태에서 end() 재호출해도 completed 유지(뒤로 안 돌아감)
    const endPublish = await hit(`/api/v1/trips/${endTripId}/publish`, { method: 'PATCH', token, body: { visibility: 'private' } });
    check('publish로 completed 전환(사전조건)', endPublish.status === 200 && endPublish.json?.status === 'completed', `status=${endPublish.status}`);
    await sleep(450);
    const endAfterCompleted = await hit(`/api/v1/trips/${endTripId}/end`, { method: 'PATCH', token });
    check('completed 상태에서 end() 재호출해도 editing으로 안 돌아감(status=completed 유지)', endAfterCompleted.json?.status === 'completed', `status=${endAfterCompleted.json?.status}`);
    await sleep(450);

    // ── MP 흡수 P3(MP-BE-007): 미디어 sourceType + 갤러리 추가 + 006 접근제어 3번째 경로 ──
    const galleryTrip = await hit('/api/v1/trips', { method: 'POST', token, body: { title: 'MP3 갤러리 검증용' } });
    const galleryTripId = galleryTrip.json.id;
    await sleep(450);
    await hit(`/api/v1/trips/${galleryTripId}/status`, { method: 'PATCH', token, body: { status: 'editing' } });
    await sleep(450);

    // sourceType 생략 시 기존 그대로(trip_record 기본값) — 무회귀 확인
    const defaultUpload = await hit('/api/v1/media/upload-url', { method: 'POST', token, body: { mime: 'image/jpeg', bytes: 1000 } });
    check('sourceType 생략 업로드도 201(무회귀)', defaultUpload.status === 201, `status=${defaultUpload.status}`);
    const defaultUploadMedia = await prisma.media.findUnique({ where: { id: BigInt(defaultUpload.json.mediaId) } });
    check('sourceType 생략 시 기본값 trip_record + tripId=null', defaultUploadMedia?.sourceType === 'trip_record' && defaultUploadMedia?.tripId === null, `sourceType=${defaultUploadMedia?.sourceType} tripId=${defaultUploadMedia?.tripId}`);
    await sleep(450);

    // gallery_upload인데 tripId 누락 — 400
    const galleryNoTripId = await hit('/api/v1/media/upload-url', { method: 'POST', token, body: { mime: 'image/jpeg', bytes: 1000, sourceType: 'gallery_upload' } });
    check('gallery_upload인데 tripId 누락은 400', galleryNoTripId.status === 400, `status=${galleryNoTripId.status}`);
    await sleep(450);

    // 존재하지 않는 트립에 갤러리 업로드 시도 — 404(존재 노출 방지, ownedTrip과 동일 관례)
    const galleryOtherTrip = await hit('/api/v1/media/upload-url', { method: 'POST', token, body: { mime: 'image/jpeg', bytes: 1000, sourceType: 'gallery_upload', tripId: 999999999 } });
    check('존재하지 않는 tripId로 갤러리 업로드는 404', galleryOtherTrip.status === 404, `status=${galleryOtherTrip.status}`);
    await sleep(450);

    // 정상 갤러리 업로드 — sourceType/tripId 저장 확인
    const galleryUpload = await hit('/api/v1/media/upload-url', { method: 'POST', token, body: { mime: 'image/jpeg', bytes: 1000, sourceType: 'gallery_upload', tripId: Number(galleryTripId) } });
    check('갤러리 업로드 201', galleryUpload.status === 201, `status=${galleryUpload.status}`);
    const galleryMediaId = galleryUpload.json.mediaId;
    const galleryMediaRow = await prisma.media.findUnique({ where: { id: BigInt(galleryMediaId) } });
    check(
      'MP-BE-007 sourceType=gallery_upload + tripId 저장(tripItemId는 없음)',
      galleryMediaRow?.sourceType === 'gallery_upload' && galleryMediaRow?.tripId === BigInt(galleryTripId) && galleryMediaRow?.tripItemId === null,
      `sourceType=${galleryMediaRow?.sourceType} tripId=${galleryMediaRow?.tripId} tripItemId=${galleryMediaRow?.tripItemId}`,
    );
    // 실제 S3 업로드/complete()는 이 검증 범위 밖(TR-SRV-002가 이미 커버) — ready로 직접 전환해 이후 단계 진행
    await prisma.media.update({ where: { id: BigInt(galleryMediaId) }, data: { status: 'ready' } });
    await sleep(450);

    // editor_state의 IMAGE 객체로 참조(mediaId만, tripItemId 없이) — MP-BE-007 ③④⑤
    const galleryAutosave = await hit(`/api/v1/trips/${galleryTripId}/editor/autosave`, {
      method: 'POST',
      token,
      body: {
        dayNumber: 1,
        revision: 0,
        editorState: { objects: [{ objectId: 'g1', objectType: 'IMAGE', x: 0, y: 0, width: 100, height: 100, rotation: 0, layer: 1, mediaId: galleryMediaId }] },
      },
    });
    check('갤러리 미디어를 editor_state IMAGE 객체로 참조 저장 성공', galleryAutosave.status === 200, `status=${galleryAutosave.status}`);
    await sleep(450);

    // 006 접근제어 — 갤러리 미디어도 비공개 트립이면 소유자 아닌 남은 차단(무약화 확인)
    const GALLERY_OTHER_USER = 90003;
    const otherToken = tokenFor(GALLERY_OTHER_USER);
    const galleryAccessPrivate = await hit(`/api/v1/media/${galleryMediaId}`, { token: otherToken });
    check('비공개 트립의 갤러리 미디어는 소유자 아니면 403(006 무약화)', galleryAccessPrivate.status === 403, `status=${galleryAccessPrivate.status}`);
    await sleep(450);

    // 공개 게시 후엔 접근 가능해야 함(2번 해결안 — Media.tripId 경로가 실제로 열어줌)
    const galleryPublish = await hit(`/api/v1/trips/${galleryTripId}/publish`, { method: 'PATCH', token, body: { visibility: 'public' } });
    check('갤러리 미디어 참조 트립도 정상 게시(013 통과 — ready+본인소유)', galleryPublish.status === 200 && galleryPublish.json?.visibility === 'public', `status=${galleryPublish.status} body=${JSON.stringify(galleryPublish.json)}`);
    await sleep(450);

    const galleryAccessPublic = await hit(`/api/v1/media/${galleryMediaId}`, { token: otherToken });
    check(
      'MP-BE-007 해결안 ② 실측 — 공개 트립이면 갤러리 미디어도 소유자 아닌 사용자가 접근 가능',
      galleryAccessPublic.status === 200 && typeof galleryAccessPublic.json?.url === 'string',
      `status=${galleryAccessPublic.status} body=${JSON.stringify(galleryAccessPublic.json)}`,
    );
    await sleep(450);

    // ── 계정삭제 purge — 신규 테이블(trip_daily_courses/trip_item_decorations/idempotency_keys) orphan 방지 확인 ──
    // update도 명시 — 이전 실행에서 이미 tombstone(deletedAt 설정)된 상태로 남아있으면 upsert의 빈
    // update:{}로는 안 풀려서 deleteAccount()가 매번 404를 냄(반복 실행 시 재현됐던 스크립트 버그).
    await prisma.user.upsert({
      where: { id: BigInt(TEST_USER) },
      create: { id: BigInt(TEST_USER), email: `verify-p5-${TEST_USER}@test.local`, nickname: 'p5검증' },
      update: { deletedAt: null, status: 'active', email: `verify-p5-${TEST_USER}@test.local`, nickname: 'p5검증' },
    });
    // MP 흡수 P4(MP-BE-022) — confirmDeletion()은 AccountDeletionJob이 이미 있으면(감사로그라 purge
    // 대상에서 제외돼 이전 실행 것이 그대로 남아있음) 새로 안 지우고 그 job을 그대로 반환(멱등) —
    // 이 스크립트가 매번 같은 TEST_USER를 재사용해서 이전 실행의 stale job이 있으면 이번 실행이 만든
    // 데이터를 실제로는 안 지우고 넘어가는 재현된 버그가 있었음(같은 이유로 다른 verify 스크립트들은
    // 실행 전에 이미 이 정리를 함) — 그래서 여기서도 실행 전에 명시적으로 지움.
    await prisma.accountDeletionJob.deleteMany({ where: { userId: BigInt(TEST_USER) } });
    const purge = await hit('/api/v1/account', { method: 'DELETE', token });
    check('계정삭제 200', purge.status === 200, `status=${purge.status}`);

    const decosAfterPurge = await prisma.tripItemDecoration.findMany({ where: { tripItemId: BigInt(day1Item.json.id) } });
    check('계정삭제 후 trip_item_decorations orphan 없음', decosAfterPurge.length === 0, `count=${decosAfterPurge.length}`);
    const dailyAfterPurge = await prisma.tripDailyCourse.findMany({ where: { tripId: BigInt(p5TripId) } });
    check('계정삭제 후 trip_daily_courses orphan 없음', dailyAfterPurge.length === 0, `count=${dailyAfterPurge.length}`);
    const idemKeysAfterPurge = await prisma.idempotencyKey.findMany({ where: { userId: BigInt(TEST_USER) } });
    check('계정삭제 후 idempotency_keys orphan 없음', idemKeysAfterPurge.length === 0, `count=${idemKeysAfterPurge.length}`);
    const editorStatesAfterPurge = await prisma.diaryEditorState.findMany({ where: { tripId: BigInt(editorTripId) } });
    check('계정삭제 후 diary_editor_states orphan 없음', editorStatesAfterPurge.length === 0, `count=${editorStatesAfterPurge.length}`);

    await prisma.placeCache.deleteMany({ where: { contentId: P5_PLACE_ID } });
  } finally {
    await app.close();
    await prisma.trip.deleteMany({ where: { userId: BigInt(TEST_USER) } });
    await prisma.region.deleteMany({ where: { id: REGION_ID } });
    await prisma.$disconnect();
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
