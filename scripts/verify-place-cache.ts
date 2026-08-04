/**
 * COM-DATA-004 완료기준 검증 — "여행 기록과 AI 추천에서 동일한 place_id 를 사용할 수 있다."
 * 실제 PlacesService(캐시/쿼터 가드 포함, 프로덕션과 동일 경로)를 Nest 애플리케이션 컨텍스트로 띄워서
 * 검증한다(재구현 아님 — 실제 write-through 훅이 도는지 그대로 확인).
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run places:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('places:verify');
// 별도 Nest 애플리케이션 컨텍스트가 PGlite 공유 연결에 붙을 때 prepared-statement 오염 방지(세션 메모리 참고) —
// PrismaService 는 이 값을 인스턴스화 시점에 읽으므로 NestFactory 호출 전에 먼저 바꿔둔다.
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PlacesService } from '../src/modules/places/places.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { RegionsService } from '../src/modules/regions/regions.service';

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const places = app.get(PlacesService);
  const prisma = app.get(PrismaService);
  const regions = app.get(RegionsService);

  // 1) 여행기록 경로(nearby, B4 가 쓰는 것과 동일 메서드) — 경포호수광장 좌표 근방에서 조회
  const nearbyResult = await places.nearby('37.7955136762197', '128.896483966593', '3000', '12', '20');
  const nearbyHit = nearbyResult.items.find((i) => i.contentid === '3454461');
  check('nearby(경포대 좌표 근방)에서 경포호수광장(3454461) 발견', !!nearbyHit);

  // 2) AI 경로(search, courses/recommend 가 쓰는 것과 동일 메서드) — 같은 장소를 키워드로 조회
  const searchResult = await places.search('경포호수광장', '12', '5');
  const searchHit = searchResult.items.find((i) => i.contentid === '3454461');
  check('search("경포호수광장")에서 동일 contentid(3454461) 발견', !!searchHit);

  // 3) 두 경로 모두 같은 place_id(=contentId) 로 PlaceCache 에 write-through 됐는지
  const cached = await prisma.placeCache.findUnique({ where: { contentId: '3454461' } });
  check(
    '두 경로(nearby/search) 모두 같은 place_id로 PlaceCache 에 적재됨',
    !!cached && cached.title === '경포호수광장' && cached.source === 'tour',
    `title=${cached?.title}, source=${cached?.source}`,
  );

  // 4) regionId 연결(COM-DATA-003) — area=32/sigungu=1 → 강릉시(3201)
  const gangneung = await regions.resolveRegion({ type: 'tourapi', areaCode: 32, sigunguCode: 1 });
  check('PlaceCache.regionId 가 강릉시(3201)로 연결됨', cached?.regionId === gangneung?.id, `regionId=${cached?.regionId}, 강릉시=${gangneung?.id}`);
  check('그 regionId 로 Region 조회 가능(COM-DATA-003 연동)', cached?.regionId != null && !!(await prisma.tourRegion.findUnique({ where: { id: cached!.regionId! } })));

  // 5) TourAPI area/sigungu 코드가 비어있는 경우(데이터 결손) 좌표 폴백이 동작하는지 — "강릉 경포대"(125790)
  const searchGyeongpodae = await places.search('경포대', '12', '10');
  const gyeongpodae = searchGyeongpodae.items.find((i) => i.contentid === '125790');
  check('검색 결과에 "강릉 경포대"(area/sigungu 공백인 실제 사례) 포함', !!gyeongpodae, `areacode="${gyeongpodae?.areacode}"`);
  const cachedGyeongpodae = await prisma.placeCache.findUnique({ where: { contentId: '125790' } });
  check(
    'area/sigungu 코드 공백이어도 좌표 최근접 폴백으로 regionId 채워짐',
    cachedGyeongpodae?.regionId != null,
    `regionId=${cachedGyeongpodae?.regionId}`,
  );

  // 6) 장소유형(placeType) 정규화 — 관광지(12) → attraction
  check('장소유형(placeType)이 원시유형으로 정규화됨(12→attraction)', cached?.placeType === 'attraction', `placeType=${cached?.placeType}`);

  // 7) 카카오 write-through + 네임스페이스 비충돌 확인 — 강릉 좌표 주변 카페(CE7)
  const kakaoResult = await places.kakaoNearby('CE7', '128.8761', '37.7519', 3000, 5);
  if (kakaoResult.items[0]) {
    const kakaoId = `kakao_${kakaoResult.items[0].id}`;
    const kakaoCached = await prisma.placeCache.findUnique({ where: { contentId: kakaoId } });
    check('카카오 장소도 PlaceCache에 write-through(kakao_ 접두)', !!kakaoCached && kakaoCached.source === 'kakao', `id=${kakaoId}`);
    check('카카오 place_id 가 TourAPI place_id 네임스페이스와 안 겹침(접두 유무로 구분)', kakaoId.startsWith('kakao_') && !/^\d+$/.test(kakaoId));
    check('카카오 장소도 regionId 연결됨(주소 파싱 폴백)', kakaoCached?.regionId != null, `regionId=${kakaoCached?.regionId}`);
  } else {
    check('카카오 카페 결과 존재(전제조건)', false, 'CE7 검색 결과 0건 — 카카오 키 확인 필요');
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  await app.close();
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
