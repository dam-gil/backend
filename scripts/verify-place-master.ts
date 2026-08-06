/**
 * AI-DATA-003/004 실배선 검증(2026-08-06) — "사용자가 선택한 외부 장소가 Place Master에 정상
 * 연결된다"(003) + "크로스소스 중복이 자동 통합된다"(004) + best-effort 격리(장애가 코스 생성을
 * 막지 않음)를 실제 CoursesService/PlaceMasterService 를 Nest 컨텍스트로 띄워서 검증한다(재구현 아님).
 *
 * ⚠️ 004는 합성 시나리오다 — 실제 코스 흐름에서 mustInclude/liked/start 는 resolveKeyword() 가 TourAPI
 * 검색으로만 채우기 때문에 크로스소스(tour:+kakao:) 중복은 자연발생하지 않는다. 여기서는
 * PlaceMasterService.ensurePlace() 를 정규화된 tour/kakao 객체로 직접 두 번 호출해서 dedup
 * 로직(scorePlaceMatch)이 실제로 도달 가능하고 정상 동작함을 증명한다 — "로직 배선·도달성" 검증이지
 * "실 코스 흐름에서 발생한 중복을 잡았다"는 검증이 아니다.
 *
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run placemaster:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('placemaster:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { CoursesService } from '../src/modules/courses/courses.service';
import { PlacesService } from '../src/modules/places/places.service';
import { PlaceMasterService } from '../src/modules/places/place-master.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { normalizeTourPlace, normalizeKakaoPlace } from '../src/modules/places/place-normalizer';

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

const TEST_USER_ID = 1n; // 이미 존재하는 로컬 dev 유저를 가정하지 않고, 매 실행 전 upsert 로 보장(main() 참고)

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const courses = app.get(CoursesService);
  const places = app.get(PlacesService);
  const placeMaster = app.get(PlaceMasterService);
  const prisma = app.get(PrismaService);

  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    create: { id: TEST_USER_ID, email: 'placemaster-verify@test.local', nickname: 'placemaster-verify', provider: 'local' },
    update: {},
  });

  // ── 003: mustInclude 로 선택한 실 장소가 Place Master 에 연결되는지 ──────────────────
  const keyword = '첨성대';
  const found = await places.search(keyword, undefined, '10');
  const target = found.items.find((it: any) => String(it.title).includes(keyword) && it.mapx && it.mapy);
  if (!target) {
    check(`사전조건: TourAPI 검색으로 "${keyword}" 후보를 찾음`, false, 'TourAPI 응답에 후보 없음 — 이후 003 검증 스킵');
  } else {
    check(`사전조건: TourAPI 검색으로 "${keyword}" 후보를 찾음`, true, `contentid=${target.contentid}`);

    await prisma.placeExternalLink.deleteMany({ where: { source: 'tour', externalPlaceId: String(target.contentid) } }).catch(() => undefined);

    const before = await prisma.placeExternalLink.findUnique({
      where: { source_externalPlaceId: { source: 'tour', externalPlaceId: String(target.contentid) } },
    });
    check('사전조건: 테스트 전 해당 장소는 Place Master 미연결 상태(정리됨)', before === null);

    const course = await courses.generate(TEST_USER_ID, { area: 35, mustInclude: [keyword], transport: 'car', days: 1 } as any);
    check('코스 생성 자체는 정상 완료(mustInclude 포함)', Array.isArray(course.items) && course.items.length > 0, `items=${course.items.length}`);

    const link = await prisma.placeExternalLink.findUnique({
      where: { source_externalPlaceId: { source: 'tour', externalPlaceId: String(target.contentid) } },
    });
    check('003: mustInclude 로 선택한 장소가 PlaceExternalLink 에 실제로 연결됨', link !== null, link ? `place_id=${link.placeId}` : undefined);

    if (link) {
      const place = await prisma.place.findUnique({ where: { id: link.placeId } });
      check('003: 연결된 Place row 가 실제로 존재하고 title 이 일치', !!place && place.title === target.title, place ? `title=${place.title}` : undefined);
    }
  }

  // ── 004(합성): tour + kakao 로 정규화한 "같은 장소"가 ensurePlace 두 번째 호출에서 자동 병합되는지 ──
  const syntheticId = `verify-dedup-${Date.now()}`;
  const tourItem = {
    contentid: syntheticId,
    title: '검증용가상장소',
    addr1: '경상북도 경주시 검증로 1',
    tel: '054-000-0000',
    mapx: '129.2115',
    mapy: '35.8356',
    contenttypeid: '12',
  };
  const kakaoItem = {
    id: `k-${syntheticId}`,
    place_name: '검증용가상장소',
    road_address_name: '경상북도 경주시 검증로 1',
    x: '129.2116', // 10m 이내 오차 — 동일 장소로 인식돼야 함
    y: '35.8356',
    category_name: '음식점 > 한식',
    kakaoLane: 'food' as const,
  };

  const tourNormalized = normalizeTourPlace(tourItem, { regionId: null });
  const first = await placeMaster.ensurePlace(tourNormalized);
  check('004 사전: 합성 tour: 장소 최초 생성', first.created === true, `place_id=${first.id}`);

  const kakaoNormalized = normalizeKakaoPlace(kakaoItem, { regionId: null, lane: 'food' });
  const second = await placeMaster.ensurePlace(kakaoNormalized);
  check(
    '004: 같은 실장소를 kakao: 소스로 넣으면 새로 안 만들고 기존 place 에 자동 병합됨(AUTO_MATCHED)',
    second.created === false && second.id === first.id,
    `first=${first.id} second=${second.id}`,
  );

  const mergeLog = await prisma.placeMergeLog.findFirst({ where: { targetPlaceId: first.id, mergedExternalPlaceId: kakaoNormalized.externalPlaceId } });
  check('004: PlaceMergeLog 에 병합 이력이 기록됨', !!mergeLog, mergeLog ? `matchType=${mergeLog.matchType} score=${mergeLog.matchScore?.toFixed(2)}` : undefined);

  // 정리(다음 실행 재현성)
  await prisma.placeExternalLink.deleteMany({ where: { placeId: first.id } });
  await prisma.placeMergeLog.deleteMany({ where: { targetPlaceId: first.id } });
  await prisma.place.deleteMany({ where: { id: first.id } });

  // ── best-effort: ensurePlaces 가 실패해도 코스 생성은 정상 완료되는지 ──────────────────
  const originalEnsurePlaces = placeMaster.ensurePlaces.bind(placeMaster);
  (placeMaster as any).ensurePlaces = async () => {
    throw new Error('강제 주입 실패(best-effort 격리 검증용)');
  };
  try {
    const course = await courses.generate(TEST_USER_ID, { area: 35, mustInclude: ['불국사'], transport: 'car', days: 1 } as any);
    check('best-effort: Place Master 연결이 강제로 실패해도 코스 생성은 정상 완료됨', Array.isArray(course.items) && course.items.length > 0, `items=${course.items.length}`);
  } finally {
    (placeMaster as any).ensurePlaces = originalEnsurePlaces;
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  await app.close();
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
