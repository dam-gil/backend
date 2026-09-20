/**
 * Search 모듈 검증(2026-08-31) — 지역 필터 트리, 비공개 다이어리 미노출, 탈퇴 사용자 미노출,
 * q 또는 regionId 중 최소 하나 필수 조건을 실제 Nest HTTP 서버 부트스트랩으로 확인한다.
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run search:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('search:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';

(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

const PORT = 3201;
const BASE = `http://127.0.0.1:${PORT}`;
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

async function hit(path: string, opts: { method?: string } = {}) {
  const res = await fetch(`${BASE}${path}`, { method: opts.method ?? 'GET' });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-json */
  }
  return { status: res.status, json };
}

const FIXTURE_USER_IDS = [BigInt(90001), BigInt(90002), BigInt(90003), BigInt(90004)];
const FIXTURE_TRIP_OWNER_IDS = [BigInt(90001), BigInt(90002), BigInt(90003)];
const FIXTURE_FESTIVAL_IDS = ['festival:9000101', 'festival:9000102'];

/**
 * 이 스크립트가 만든 픽스처만 지운다(자식 → 부모 순서).
 *
 * seedData() 앞에서 한 번(이전 실행이 중간에 죽었을 때를 위한 방어), 그리고 **끝난 뒤 finally 에서
 * 한 번 더** 부른다. 예전에는 앞에서만 지워서 실행이 끝나면 유저 4명이 dev DB 에 계속 상주했고,
 * 다른 검증 스크립트가 "전체 유저 수"를 세는 순간 그게 노이즈가 됐다.
 */
async function cleanupFixtures() {
  await prisma.tripRegion.deleteMany({
    where: { trip: { userId: { in: FIXTURE_TRIP_OWNER_IDS } } },
  });
  await prisma.trip.deleteMany({ where: { userId: { in: FIXTURE_TRIP_OWNER_IDS } } });
  await prisma.festival.deleteMany({ where: { id: { in: FIXTURE_FESTIVAL_IDS } } });
  await prisma.user.deleteMany({ where: { id: { in: FIXTURE_USER_IDS } } });
}

async function seedData() {
  await cleanupFixtures();

  const targetUser = await prisma.user.upsert({
    where: { id: BigInt(90001) },
    create: { id: BigInt(90001), email: 'search-active@test.local', nickname: '검색활성유저' },
    update: { nickname: '검색활성유저', deletedAt: null, status: 'active' },
  });

  const deletedUser = await prisma.user.upsert({
    where: { id: BigInt(90002) },
    create: {
      id: BigInt(90002),
      email: 'search-deleted@test.local',
      nickname: '검색탈퇴유저',
      status: 'deleted',
      deletedAt: new Date(),
    },
    update: { nickname: '검색탈퇴유저', deletedAt: new Date(), status: 'deleted' },
  });

  for (const region of [
    { id: 'sido:1', level: 'sido', name: '서울' },
    { id: 'sido:2', level: 'sido', name: '부산' },
    { id: 'sgg:1_1', level: 'sgg', name: '강남구', parentId: 'sido:1' },
    { id: 'sgg:1_2', level: 'sgg', name: '강북구', parentId: 'sido:1' },
    { id: 'sgg:2_1', level: 'sgg', name: '해운대구', parentId: 'sido:2' },
  ] as const) {
    await prisma.region.upsert({
      where: { id: region.id },
      create: { ...region },
      update: { name: region.name, parentId: region.parentId ?? null },
    });
  }

  const publicTrip = await prisma.trip.create({
    data: {
      userId: targetUser.id,
      title: '강남 공개 여행기',
      visibility: 'public',
      publishedAt: new Date(),
      isDeleted: false,
      status: 'completed',
    },
  });

  const privateTrip = await prisma.trip.create({
    data: {
      userId: targetUser.id,
      title: '강남 비공개 여행기',
      visibility: 'private',
      publishedAt: new Date(),
      isDeleted: false,
      status: 'completed',
    },
  });

  await prisma.tripRegion.upsert({
    where: { tripId_regionId: { tripId: publicTrip.id, regionId: 'sgg:1_1' } },
    create: { tripId: publicTrip.id, regionId: 'sgg:1_1' },
    update: {},
  });
  await prisma.tripRegion.upsert({
    where: { tripId_regionId: { tripId: privateTrip.id, regionId: 'sgg:1_1' } },
    create: { tripId: privateTrip.id, regionId: 'sgg:1_1' },
    update: {},
  });

  await prisma.festival.upsert({
    where: { id: 'festival:9000101' },
    create: {
      id: 'festival:9000101',
      externalId: '9000101',
      name: '서울 강남 축제',
      address: '서울 강남구 테스트로',
      regionId: 'sgg:1_1',
      isSearchable: true,
      emdName: '강남동',
      riName: '테스트리',
      // sync 가 이미지를 채운 축제 — imageUrl 이 그대로 나와야 한다.
      firstImage: 'https://tong.visitkorea.or.kr/cms/resource/00/9000101_image2_1.jpg',
    },
    update: {
      name: '서울 강남 축제',
      regionId: 'sgg:1_1',
      isSearchable: true,
      address: '서울 강남구 테스트로',
      emdName: '강남동',
      riName: '테스트리',
      firstImage: 'https://tong.visitkorea.or.kr/cms/resource/00/9000101_image2_1.jpg',
    },
  });

  await prisma.festival.upsert({
    where: { id: 'festival:9000102' },
    create: {
      id: 'festival:9000102',
      externalId: '9000102',
      name: '부산 해운대 축제',
      address: '부산 해운대구 테스트로',
      regionId: 'sgg:2_1',
      isSearchable: true,
      emdName: '중동',
      riName: '테스트리',
      // 이미지가 없는 축제(종료 축제처럼 sync 에 안 잡힌 행) — imageUrl 이 null 로 나와야 한다.
      firstImage: null,
    },
    update: {
      name: '부산 해운대 축제',
      regionId: 'sgg:2_1',
      isSearchable: true,
      address: '부산 해운대구 테스트로',
      emdName: '중동',
      riName: '테스트리',
      firstImage: null,
    },
  });

  await prisma.user.upsert({
    where: { id: BigInt(90003) },
    create: { id: BigInt(90003), email: 'search-active2@test.local', nickname: '검색탈퇴아님' },
    update: { nickname: '검색탈퇴아님', deletedAt: null, status: 'active' },
  });

  await prisma.user.upsert({
    where: { id: BigInt(90004) },
    create: { id: BigInt(90004), email: 'search-english@test.local', nickname: 'SeoulTraveler' },
    update: { nickname: 'SeoulTraveler', deletedAt: null, status: 'active' },
  });

  return { publicTripId: publicTrip.id.toString(), privateTripId: privateTrip.id.toString(), targetUserId: targetUser.id.toString() };
}

async function main() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(PORT);

  try {
    await seedData();

    const regionFilters = await hit('/api/v1/search/region-filters');
    const regionItems = regionFilters.json?.items ?? [];
    check('GET /search/region-filters 200', regionFilters.status === 200, `status=${regionFilters.status}`);
    check('시도 정렬은 TourAPI areaCode 순', regionItems.map((item: any) => item.id).slice(0, 2).join(',') === 'sido:1,sido:2' || regionItems[0]?.id === 'sido:1', `ids=${regionItems.map((item: any) => item.id).join(',')}`);

    const seoulChildren = regionItems.find((item: any) => item.id === 'sido:1')?.children.map((child: any) => child.name) ?? [];
    const sortedSeoulChildren = [...seoulChildren].sort((a, b) => a.localeCompare(b, 'ko-KR'));
    check('시군구는 가나다순', JSON.stringify(seoulChildren) === JSON.stringify(sortedSeoulChildren), `children=${seoulChildren.join(',')}`);

    const festivalRegion = await hit('/api/v1/search/festivals?regionId=sgg:1_1');
    check('GET /search/festivals?regionId=sgg:1_1 200', festivalRegion.status === 200, `status=${festivalRegion.status}`);
    check('festival regionId 필터는 q 없이 동작', (festivalRegion.json?.total ?? 0) > 0, `total=${festivalRegion.json?.total}`);

    // 축제 대표 이미지 — DB 컬럼 firstImage 가 응답에서 imageUrl 로 나오는지.
    // 이미지가 있는 행(9000101)과 없는 행(9000102)을 둘 다 태워서, "채워짐"과 "null 폴백"을
    // 같이 확인한다. 종료된 축제는 주간 festivals:sync(eventStartDate=오늘) 응답에 안 잡혀
    // 계속 null 로 남기 때문에, null 이 정상 계약이라는 걸 고정해 둔다.
    const withImage = (festivalRegion.json?.items ?? []).find((f: any) => f.externalId === '9000101');
    check(
      '/search/festivals item 에 imageUrl 키가 존재',
      withImage != null && 'imageUrl' in withImage,
      `item=${JSON.stringify(withImage ?? null)}`,
    );
    check(
      'sync 가 채운 축제는 imageUrl 이 TourAPI 이미지 URL',
      withImage?.imageUrl === 'https://tong.visitkorea.or.kr/cms/resource/00/9000101_image2_1.jpg',
      `imageUrl=${withImage?.imageUrl}`,
    );

    // 2026-09-20 운영 사고 고정: sync 가 regionId 를 NULL 로 덮어써서 "regionId 있는 축제"와
    // "이미지 있는 축제"가 서로소가 됐고, 지역 필터 검색은 늘 imageUrl:null 만 돌려줬다.
    // regionId 로 걸러도 이미지가 나온다는 걸 여기서 못 박는다(회귀 시 즉시 실패).
    check(
      'regionId 필터 결과에 imageUrl 이 실제로 채워져 나온다',
      withImage?.regionId === 'sgg:1_1' && typeof withImage?.imageUrl === 'string' && withImage.imageUrl.length > 0,
      `regionId=${withImage?.regionId} imageUrl=${withImage?.imageUrl}`,
    );
    check(
      'imageUrl 은 https 로 나간다(앱 mixed content 방지)',
      String(withImage?.imageUrl ?? '').startsWith('https://'),
      `imageUrl=${withImage?.imageUrl}`,
    );

    const withoutImage = await hit('/api/v1/search/festivals?regionId=sgg:2_1');
    const noImageItem = (withoutImage.json?.items ?? []).find((f: any) => f.externalId === '9000102');
    check(
      '이미지 없는 축제는 imageUrl 이 null 폴백(키는 유지)',
      noImageItem != null && 'imageUrl' in noImageItem && noImageItem.imageUrl === null,
      `imageUrl=${JSON.stringify(noImageItem?.imageUrl)}`,
    );

    const diariesByRegion = await hit('/api/v1/search/diaries?regionId=sgg:1_1');
    check('GET /search/diaries?regionId=sgg:1_1 200', diariesByRegion.status === 200, `status=${diariesByRegion.status}`);
    check('diary regionId 필터는 q 없이 동작', (diariesByRegion.json?.total ?? 0) >= 1, `total=${diariesByRegion.json?.total}`);
    check('비공개 다이어리는 노출 안 됨', !((diariesByRegion.json?.items ?? []).some((trip: any) => trip.title === '강남 비공개 여행기')), `items=${(diariesByRegion.json?.items ?? []).map((trip: any) => trip.title).join(',')}`);

    const users = await hit('/api/v1/search/users?q=검색');
    check('GET /search/users?q=검색 200', users.status === 200, `status=${users.status}`);
    check('탈퇴 사용자는 search/users 에서 제외', !((users.json?.items ?? []).some((user: any) => user.nickname === '검색탈퇴유저')), `items=${(users.json?.items ?? []).map((user: any) => user.nickname).join(',')}`);

    const koreanUnified = await hit('/api/v1/search/unified?q=강남');
    check('GET /search/unified?q=강남 200', koreanUnified.status === 200, `status=${koreanUnified.status}`);
    check('한글 통합검색은 region mode', koreanUnified.json?.mode === 'region', `mode=${koreanUnified.json?.mode}`);
    check('한글 통합검색은 regions 포함', Array.isArray(koreanUnified.json?.regions) && koreanUnified.json.regions.length > 0, `regions=${koreanUnified.json?.regions?.length ?? 0}`);
    check('한글 통합검색은 festivals 포함', Array.isArray(koreanUnified.json?.festivals) && koreanUnified.json.festivals.length > 0, `festivals=${koreanUnified.json?.festivals?.length ?? 0}`);
    check('한글 통합검색은 diaries 포함', Array.isArray(koreanUnified.json?.diaries) && koreanUnified.json.diaries.length > 0, `diaries=${koreanUnified.json?.diaries?.length ?? 0}`);
    check('한글 통합검색은 비공개 다이어리 비노출', !(koreanUnified.json?.diaries ?? []).some((trip: any) => trip.title === '강남 비공개 여행기'), `diaries=${(koreanUnified.json?.diaries ?? []).map((trip: any) => trip.title).join(',')}`);

    const englishUnified = await hit('/api/v1/search/unified?q=seoul');
    check('GET /search/unified?q=seoul 200', englishUnified.status === 200, `status=${englishUnified.status}`);
    check('영문 통합검색은 user mode', englishUnified.json?.mode === 'user', `mode=${englishUnified.json?.mode}`);
    check('영문 통합검색은 users만 포함', Array.isArray(englishUnified.json?.users) && englishUnified.json.users.length > 0 && !('regions' in englishUnified.json) && !('festivals' in englishUnified.json) && !('diaries' in englishUnified.json), `users=${englishUnified.json?.users?.length ?? 0}`);

    const emptyUnified = await hit('/api/v1/search/unified?q=   ');
    check('q 빈 문자열은 unified 검색에서 400', emptyUnified.status === 400, `status=${emptyUnified.status}`);

    const festivalsNoFilter = await hit('/api/v1/search/festivals');
    check('q 또는 regionId 없이 festival 조회는 400', festivalsNoFilter.status === 400, `status=${festivalsNoFilter.status}`);

    const diariesNoFilter = await hit('/api/v1/search/diaries');
    check('q 또는 regionId 없이 diary 조회는 400', diariesNoFilter.status === 400, `status=${diariesNoFilter.status}`);
  } finally {
    await app.close();
    await cleanupFixtures(); // 실행 후 잔존 0 — 픽스처를 dev DB 에 남기지 않는다
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
