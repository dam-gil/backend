import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';

assertNotProduction('placemaster-cross-source:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PlaceMasterService } from '../src/modules/places/place-master.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  normalizeKakaoPlace,
  normalizeTourPlace,
} from '../src/modules/places/place-normalizer';

let pass = 0;
let fail = 0;

function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} - ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass += 1;
  else fail += 1;
}

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  const placeMaster = app.get(PlaceMasterService);
  const prisma = app.get(PrismaService);

  const runId = Date.now();
  const prefix = `verify-cross-source-${runId}`;

  const externalIds: string[] = [];
  const createdPlaceIds = new Set<string>();

  try {
    console.log('=== PlaceMaster cross-source filter verify ===');

    // ------------------------------------------------------------------
    // 1) Tour A + Tour B:
    // 같은 장소처럼 보여도 동일 source끼리는 AUTO_MATCH 하면 안 된다.
    // ------------------------------------------------------------------
    const tourAId = `${prefix}-tour-a`;
    const tourBId = `${prefix}-tour-b`;
    externalIds.push(tourAId, tourBId);

    const tourA = normalizeTourPlace(
      {
        contentid: tourAId,
        title: '검증용 동일소스 관광지',
        addr1: '강원특별자치도 강릉시 검증로 101',
        tel: '033-900-1001',
        mapx: '128.900000',
        mapy: '37.790000',
        contenttypeid: '12',
      },
      { regionId: null },
    );

    const tourB = normalizeTourPlace(
      {
        contentid: tourBId,
        title: '검증용 동일소스 관광지',
        addr1: '강원특별자치도 강릉시 검증로 101',
        tel: '033-900-1001',
        mapx: '128.900030',
        mapy: '37.790030',
        contenttypeid: '12',
      },
      { regionId: null },
    );

    const sameSourceFirst = await placeMaster.ensurePlace(tourA);
    const sameSourceSecond = await placeMaster.ensurePlace(tourB);

    createdPlaceIds.add(sameSourceFirst.id);
    createdPlaceIds.add(sameSourceSecond.id);

    check(
      'Tour A 최초 생성',
      sameSourceFirst.created === true,
      `placeId=${sameSourceFirst.id}`,
    );

    check(
      'Tour A + Tour B는 같은 source이므로 자동병합하지 않음',
      sameSourceSecond.created === true &&
        sameSourceSecond.id !== sameSourceFirst.id,
      `first=${sameSourceFirst.id}, second=${sameSourceSecond.id}`,
    );

    // ------------------------------------------------------------------
    // 2) Tour C + Kakao C:
    // 실제 같은 장소이고 source가 다르면 AUTO_MATCHED가 허용되어야 한다.
    // ------------------------------------------------------------------
    const tourCId = `${prefix}-tour-c`;
    const kakaoCId = `${prefix}-kakao-c`;
    externalIds.push(tourCId, kakaoCId);

    const tourC = normalizeTourPlace(
      {
        contentid: tourCId,
        title: '검증용 교차소스 카페',
        addr1: '강원특별자치도 강릉시 검증로 202',
        tel: '033-900-2002',
        mapx: '128.910000',
        mapy: '37.800000',
        contenttypeid: '12',
      },
      { regionId: null },
    );

    const kakaoC = normalizeKakaoPlace(
      {
        id: kakaoCId,
        place_name: '검증용 교차소스 카페',
        road_address_name: '강원특별자치도 강릉시 검증로 202',
        address_name: '강원특별자치도 강릉시 검증동 202',
        phone: '033-900-2002',
        x: '128.910030',
        y: '37.800030',
        category_group_name: '카페',
        category_name: '음식점 > 카페',
      },
      { regionId: null, lane: 'cafe' },
    );

    const crossFirst = await placeMaster.ensurePlace(tourC);
    const crossSecond = await placeMaster.ensurePlace(kakaoC);

    createdPlaceIds.add(crossFirst.id);
    createdPlaceIds.add(crossSecond.id);

    check(
      'Tour C + Kakao C는 교차 source 동일 장소이므로 AUTO_MATCHED',
      crossFirst.created === true &&
        crossSecond.created === false &&
        crossSecond.id === crossFirst.id,
      `tour=${crossFirst.id}, kakao=${crossSecond.id}`,
    );

    const mergedLinks = await prisma.placeExternalLink.findMany({
      where: { placeId: crossFirst.id },
      select: {
        source: true,
        externalPlaceId: true,
        matchType: true,
      },
    });

    check(
      'AUTO_MATCHED Place에 tour+kakao 두 external link가 존재',
      mergedLinks.some(
        (link) =>
          link.source === 'tour' &&
          link.externalPlaceId === tourCId &&
          link.matchType === 'PRIMARY',
      ) &&
        mergedLinks.some(
          (link) =>
            link.source === 'kakao' &&
            link.externalPlaceId === kakaoCId &&
            link.matchType === 'AUTO_MATCHED',
        ),
      `links=${mergedLinks
        .map((link) => `${link.source}:${link.externalPlaceId}:${link.matchType}`)
        .join(', ')}`,
    );

    // ------------------------------------------------------------------
    // 3) 이미 Tour + Kakao가 연결된 Place에 Kakao D 입력:
    // 동일 source의 두 번째 Kakao ID는 기존 merged Place에 자동병합하면 안 된다.
    // ------------------------------------------------------------------
    const kakaoDId = `${prefix}-kakao-d`;
    externalIds.push(kakaoDId);

    const kakaoD = normalizeKakaoPlace(
      {
        id: kakaoDId,
        place_name: '검증용 교차소스 카페',
        road_address_name: '강원특별자치도 강릉시 검증로 202',
        address_name: '강원특별자치도 강릉시 검증동 202',
        phone: '033-900-2002',
        x: '128.910040',
        y: '37.800040',
        category_group_name: '카페',
        category_name: '음식점 > 카페',
      },
      { regionId: null, lane: 'cafe' },
    );

    const secondKakao = await placeMaster.ensurePlace(kakaoD);
    createdPlaceIds.add(secondKakao.id);

    check(
      '이미 Kakao link가 있는 Place에는 두 번째 Kakao ID를 자동병합하지 않음',
      secondKakao.created === true && secondKakao.id !== crossFirst.id,
      `existing=${crossFirst.id}, new=${secondKakao.id}`,
    );

    const badLink = await prisma.placeExternalLink.findUnique({
      where: {
        source_externalPlaceId: {
          source: 'kakao',
          externalPlaceId: kakaoDId,
        },
      },
    });

    check(
      '두 번째 Kakao ID는 별도 Place의 PRIMARY link로 저장',
      !!badLink &&
        badLink.placeId === secondKakao.id &&
        badLink.matchType === 'PRIMARY',
      badLink
        ? `placeId=${badLink.placeId}, matchType=${badLink.matchType}`
        : 'link 없음',
    );

    console.log(`\n${pass}/${pass + fail} 통과`);
  } finally {
    const placeIds = [...createdPlaceIds];

    await prisma.placeMergeCandidate.deleteMany({
      where: {
        OR: [
          { candidateExternalPlaceId: { in: externalIds } },
          ...(placeIds.length ? [{ placeId: { in: placeIds } }] : []),
        ],
      },
    });

    await prisma.placeMergeLog.deleteMany({
      where: {
        OR: [
          { mergedExternalPlaceId: { in: externalIds } },
          ...(placeIds.length ? [{ targetPlaceId: { in: placeIds } }] : []),
        ],
      },
    });

    await prisma.placeExternalLink.deleteMany({
      where: {
        OR: [
          { externalPlaceId: { in: externalIds } },
          ...(placeIds.length ? [{ placeId: { in: placeIds } }] : []),
        ],
      },
    });

    if (placeIds.length) {
      await prisma.place.deleteMany({
        where: { id: { in: placeIds } },
      });
    }

    await app.close();
  }

  if (fail > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});