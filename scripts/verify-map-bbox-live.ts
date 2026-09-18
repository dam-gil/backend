/**
 * 지도 bbox 라이브 카테고리 조회 검증 — 2026-09-18 (MAP-BE-016).
 *
 * place_cache 는 "조회된 적 있는 장소"만 쌓이는 캐시라 줌인한 화면 대부분이 비어 있다
 * (프로드 실측: 1,019건이 0.1도 셀 291개 = 셀당 평균 3.5개). 줌인 상태에서만 카카오 category.json
 * 을 rect 로 얹어 그 빈 곳을 메우고, **결과는 저장하지 않는다(ephemeral)**.
 *
 * ⚠️ 카카오를 실제로 때리지 않는다. KakaoLocalService 를 스텁으로 갈아끼워
 *   ① 쿼터를 안 쓰고 ② 프랜차이즈 밀집 같은 **원하는 상황을 결정적으로 재현**한다.
 *   (실호출은 결과가 매번 달라 "100m dedup 이 실제로 안 뭉갰는지" 를 단정할 수 없다.)
 *
 * ⚠️ 키워드 검색의 DEDUP_MAX_METERS=500 은 **불변**이어야 한다 — bbox 는 별도 상수(100m)를 쓴다.
 *    같은 상수를 공유하면 후보가 15×2 라 500m 가 안전하던 검색 쪽이 같이 좁아진다.
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('map-bbox-live:verify');
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import * as jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';
import { KakaoLocalService } from '../src/integrations/kakao-local/kakao-local.service';
import { BBOX_DEDUP_MAX_METERS, kakaoGroupCodesFor, KAKAO_GROUP_CODES_BY_MAP_CATEGORY } from '../src/modules/map/map-bbox-live';
import { DEDUP_MAX_METERS } from '../src/modules/map/map-search-merge';

(BigInt.prototype as any).toJSON = function () { return this.toString(); };
const PORT = 3218, BASE = `http://127.0.0.1:${PORT}`;
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  ok ? pass++ : fail++;
};

const U = 91800n;
// 강남역 부근 — 한 변 약 0.9km(면적 6.4e-5 deg²)로 게이팅 임계(0.01) 한참 아래
const BB = { swLat: 37.4955, swLng: 127.0245, neLat: 37.5035, neLng: 127.0325 };
const CACHED_ID = 'kakao_cache_starbucks_1';

/** 카카오 스텁 — 호출 기록을 남겨 "줌아웃 시 호출 0" 도 검증한다. */
const calls: { code: string; page: number }[] = [];
const kakaoStub = {
  async searchByCategoryInRect(code: string, _rect: unknown, page = 1) {
    calls.push({ code, page });
    if (page > 1) return { totalCount: 0, items: [], isEnd: true }; // 1페이지로 끝나는 시나리오
    if (code === 'CE7') {
      return {
        totalCount: 4,
        isEnd: true,
        items: [
          // ① place_cache 에 이미 있는 것과 **같은 실물**(5m 차이) → 중복제거 되어야 함
          { id: 'dup1', place_name: '스타벅스 강남점', category_group_code: 'CE7', address_name: '서울 강남구 역삼동', road_address_name: '서울 강남구 테헤란로 101', x: '127.0285', y: '37.4996', distance: '' },
          // ② 같은 이름이지만 **400m 떨어진 별개 매장** → 100m 임계라 안 뭉개져야 함(핵심)
          { id: 'fr2', place_name: '스타벅스 강남점', category_group_code: 'CE7', address_name: '서울 강남구 역삼동', road_address_name: '서울 강남구 테헤란로 201', x: '127.0330', y: '37.4996', distance: '' },
          // ③ 순수 신규
          { id: 'new3', place_name: '동네 작은 카페', category_group_code: 'CE7', address_name: '서울 강남구 역삼동', road_address_name: '서울 강남구 역삼로 5', x: '127.0270', y: '37.5010', distance: '' },
          // ④ 숙박 코드가 섞여 들어온 경우 → 카테고리 게이트에서 빠져야 함(방어)
          { id: 'hotel4', place_name: '강남 호텔', category_group_code: 'AD5', address_name: '서울 강남구 역삼동', road_address_name: '서울 강남구 역삼로 9', x: '127.0272', y: '37.5012', distance: '' },
        ],
      };
    }
    if (code === 'FD6') {
      return {
        totalCount: 1,
        isEnd: true,
        items: [{ id: 'food1', place_name: '역삼 국밥', category_group_code: 'FD6', address_name: '서울 강남구 역삼동', road_address_name: '서울 강남구 역삼로 11', x: '127.0290', y: '37.5000', distance: '' }],
      };
    }
    return { totalCount: 0, items: [], isEnd: true };
  },
} as unknown as KakaoLocalService;

async function cleanup() {
  await prisma.placeCache.deleteMany({ where: { contentId: { startsWith: 'kakao_cache_' } } });
  await prisma.savedPlace.deleteMany({ where: { userId: U } });
}

async function main() {
  await prisma.user.upsert({
    where: { id: U },
    create: { id: U, email: `bbox-${U}@test.local`, nickname: 'bbox검증' },
    update: { deletedAt: null, status: 'active', nickname: 'bbox검증', isTest: false },
  });
  await cleanup();

  // place_cache 기존 마커 1건(스타벅스 강남점) — 라이브 dup1 과 같은 실물
  await prisma.placeCache.create({
    data: { contentId: CACHED_ID, source: 'kakao', contentTypeId: null, title: '스타벅스 강남점', addr1: '서울 강남구 테헤란로 101', lat: 37.4996, lng: 127.0285, placeType: 'cafe', regionId: 100 },
  });
  // 그 장소를 미리 찜해 둔다 — 라이브 마커의 saved 매칭(contentId 기준) 확인용
  await prisma.savedPlace.create({ data: { userId: U, contentId: CACHED_ID } });

  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  // 카카오 실호출 대체 — 쿼터 0, 시나리오 결정적
  const real = app.get(KakaoLocalService);
  (real as any).searchByCategoryInRect = kakaoStub.searchByCategoryInRect.bind(kakaoStub);
  await app.listen(PORT);

  const H = { Authorization: 'Bearer ' + jwt.sign({ sub: String(U) }, process.env.JWT_SECRET!, { expiresIn: '15m' }) };
  const get = async (u: string) => {
    const r = await fetch(BASE + u, { headers: H });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const bboxQs = (b: typeof BB) => `swLat=${b.swLat}&swLng=${b.swLng}&neLat=${b.neLat}&neLng=${b.neLng}`;

  // ── ⑥ 상수 불변(정적) ──
  check('⑥ BBOX_DEDUP_MAX_METERS = 100', BBOX_DEDUP_MAX_METERS === 100, `=${BBOX_DEDUP_MAX_METERS}`);
  check('⑥ 키워드 DEDUP_MAX_METERS = 500 불변', DEDUP_MAX_METERS === 500, `=${DEDUP_MAX_METERS}`);
  check('⑥ 카테고리 역매핑이 단일 소스에서 파생된다',
    JSON.stringify(kakaoGroupCodesFor(['CAFE', 'FOOD'])) === JSON.stringify(['CE7', 'FD6']) &&
      kakaoGroupCodesFor(['ACTIVITY']).length === 0,
    `CAFE+FOOD=${kakaoGroupCodesFor(['CAFE', 'FOOD'])} ACTIVITY=${JSON.stringify(kakaoGroupCodesFor(['ACTIVITY']))}`);
  check('⑥ SHOPPING 은 두 코드(MT1·CS2)로 파생', (KAKAO_GROUP_CODES_BY_MAP_CATEGORY['SHOPPING'] ?? []).length === 2);

  // ── ① 줌인 bbox — FD6/CE7 라이브 마커가 뜬다 ──
  calls.length = 0;
  const r1 = await get(`/api/v1/map/places?${bboxQs(BB)}&category=CAFE,FOOD&limit=200`);
  check('① 줌인 조회 — 200', r1.status === 200, `status=${r1.status}`);
  const items1: any[] = r1.json?.items ?? [];
  const byId = new Map(items1.map((x) => [x.placeId, x]));
  check('① 라이브 CE7 마커가 뜬다(kakao_new3)', byId.has('kakao_new3'), `ids=${[...byId.keys()]}`);
  check('① 라이브 FD6 마커가 뜬다(kakao_food1)', byId.has('kakao_food1'));
  check('① 카카오 호출이 CE7·FD6 둘 다 발생', calls.some((c) => c.code === 'CE7') && calls.some((c) => c.code === 'FD6'),
    `calls=${JSON.stringify(calls)}`);

  // ── ⑥ 마커 contentId = kakao_ + raw 동봉 ──
  const live = byId.get('kakao_new3');
  check('⑥ 라이브 마커 placeId 가 kakao_ 접두', String(live?.placeId).startsWith('kakao_'));
  check('⑥ 라이브 마커에 kakaoRaw 동봉(tap→from-kakao 용)',
    live?.kakaoRaw?.id === 'new3' && live?.kakaoRaw?.x === '127.0270' && live?.kakaoRaw?.category_group_code === 'CE7',
    `raw=${JSON.stringify(live?.kakaoRaw)}`);
  check('⑥ 캐시 마커에는 kakaoRaw 가 없다(승격 불필요)', byId.get(CACHED_ID)?.kakaoRaw === undefined);

  // ── ④ place_cache 기존 마커와 라이브 중복제거 ──
  check('④ 캐시에 있는 장소는 그대로 남는다', byId.has(CACHED_ID));
  check('④ 같은 실물 라이브(dup1)는 제거된다', !byId.has('kakao_dup1'), `ids=${[...byId.keys()]}`);
  check('④ 찜 매칭 — 캐시 마커 saved=true(contentId 기준)', byId.get(CACHED_ID)?.saved === true);
  check('④ 한 번도 안 찜한 새 장소는 saved=false(정상)', byId.get('kakao_new3')?.saved === false);

  // ── ③ 밀집 샘플 — 400m 떨어진 동명 프랜차이즈는 안 뭉개짐(핵심) ──
  check('③ 100m 임계 — 동명이지만 400m 떨어진 별개 매장은 살아남는다', byId.has('kakao_fr2'),
    `fr2 존재=${byId.has('kakao_fr2')} (500m 였으면 제거됐을 케이스)`);

  // ── 방어 — 숙박 코드가 섞여도 지도에 안 뜬다 ──
  check('④ 숙박(AD5)이 섞여 와도 카테고리 게이트에서 빠진다', !byId.has('kakao_hotel4'));

  // ── ② 줌아웃(area > 0.01) — 라이브 스킵, place_cache 만 ──
  calls.length = 0;
  const wide = { swLat: 37.0, swLng: 126.7, neLat: 37.6, neLng: 127.3 }; // area=0.36 deg²
  const r2 = await get(`/api/v1/map/places?${bboxQs(wide)}&category=CAFE,FOOD&limit=200`);
  check('② 줌아웃 조회 — 200', r2.status === 200, `status=${r2.status}`);
  check('② 줌아웃 — 카카오 호출 0건(게이팅)', calls.length === 0, `calls=${calls.length}`);
  const ids2 = (r2.json?.items ?? []).map((x: any) => x.placeId);
  check('② 줌아웃 — 라이브 마커 없음(place_cache 만)', !ids2.some((id: string) => id.startsWith('kakao_new') || id.startsWith('kakao_food')),
    `ids=${ids2.slice(0, 5)}`);
  check('② 줌아웃 — coverage:partial 유지', r2.json?.coverage === 'partial' && r2.json?.source === 'place_cache');

  // ── ACTIVITY 만 고르면 호출 0(대응 코드 없음) ──
  calls.length = 0;
  await get(`/api/v1/map/places?${bboxQs(BB)}&category=ACTIVITY&limit=200`);
  check('② ACTIVITY 만 요청 — 카카오 호출 0건(대응 group code 없음)', calls.length === 0, `calls=${calls.length}`);

  // ── ephemeral — 화면 결과가 place_cache 에 저장되지 않는다 ──
  const leaked = await prisma.placeCache.count({ where: { contentId: { in: ['kakao_new3', 'kakao_food1', 'kakao_fr2'] } } });
  check('⑤ ephemeral — 라이브 결과가 place_cache 에 저장되지 않는다', leaked === 0, `저장된 건수=${leaked}`);

  await app.close();
  await cleanup();
  await prisma.user.deleteMany({ where: { id: U } });
  await prisma.$disconnect();
  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail ? 1 : 0);
}
void main();
