/**
 * TourAPI 이미지 URL https 승격 검증 — 실시간 프록시 경로(상세)와 시드 경로가 **같은 규칙**을
 * 쓰는지 고정한다.
 *
 * 왜(2026-09-20 운영 사고): http→https 승격이 preprocess-festivals(시드)에만 있어서, TourAPI 를
 * 실시간 프록시하는 상세 경로는 http 를 그대로 내보냈다. 앱이 https 라 mixed content 로 차단돼
 *   - related("근처 축제") → 실측 전수 http → 한 장도 안 보임
 *   - common.firstimage / images[] → 콘텐츠별로 http 혼재 → 상세가 검게 뜸
 *
 * 1부(순수 함수)는 외부 호출 없이 늘 돈다. 2부(운영 실데이터)는 TourAPI 를 실제로 부르므로
 * --live 를 준 실행에서만 돈다(일 900콜 쿼터 보호).
 *
 * 사용법:
 *   npm run tour-image:verify              # 순수 함수만(외부 호출 0)
 *   npm run tour-image:verify -- --live    # + 실 TourAPI 상세 응답 검사(3콜 내외)
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('tour-image:verify', {
  allowProduction: process.argv.includes('--force-production'),
});

import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PlacesService } from '../src/modules/places/places.service';
import {
  toHttpsTourImage,
  toHttpsTourImages,
  pickTourImage,
} from '../src/common/media/tour-image-url';

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

const TONG = 'tong.visitkorea.or.kr';

function pureChecks() {
  console.log('=== 1부: 정규화 규칙(외부 호출 0) ===');

  check(
    'TourAPI 이미지의 http 는 https 로 승격',
    toHttpsTourImage(`http://${TONG}/cms/resource/59/3547559_image2_1.jpg`) ===
      `https://${TONG}/cms/resource/59/3547559_image2_1.jpg`,
  );
  check('이미 https 면 그대로', toHttpsTourImage(`https://${TONG}/a.jpg`) === `https://${TONG}/a.jpg`);
  check(
    '대문자 스킴도 승격(HTTP://)',
    toHttpsTourImage(`HTTP://${TONG}/a.jpg`) === `https://${TONG}/a.jpg`,
  );

  // 안전장치 — 아무 호스트나 올리면 https 미지원 호스트의 멀쩡한 이미지가 죽는다
  check(
    '다른 호스트의 http 는 건드리지 않는다',
    toHttpsTourImage('http://example.com/a.jpg') === 'http://example.com/a.jpg',
  );
  check(
    '호스트명이 부분일치하는 사칭 도메인은 승격 안 함',
    toHttpsTourImage(`http://evil-${TONG}.attacker.test/a.jpg`) ===
      `http://evil-${TONG}.attacker.test/a.jpg`,
  );

  // 빈 값 계약 — 여기서 '' → null 로 바꾸면 기존 응답 계약이 깨진다
  check('빈 문자열은 그대로', toHttpsTourImage('') === '');
  check('null 은 그대로', toHttpsTourImage(null) === null);
  check('undefined 는 그대로', toHttpsTourImage(undefined) === undefined);

  const arr = toHttpsTourImages([`http://${TONG}/1.jpg`, null, `https://${TONG}/2.jpg`, '']);
  check(
    '배열은 빈 값 제거 + 전건 승격(순서 유지)',
    arr.length === 2 && arr[0] === `https://${TONG}/1.jpg` && arr[1] === `https://${TONG}/2.jpg`,
    JSON.stringify(arr),
  );

  check(
    'pickTourImage: firstimage 우선 + 승격',
    pickTourImage({ firstimage: `http://${TONG}/a.jpg`, firstimage2: `http://${TONG}/b.jpg` }) ===
      `https://${TONG}/a.jpg`,
  );
  check(
    'pickTourImage: firstimage 가 비면 firstimage2 폴백',
    pickTourImage({ firstimage: '', firstimage2: `http://${TONG}/b.jpg` }) === `https://${TONG}/b.jpg`,
  );
  check('pickTourImage: 둘 다 없으면 null', pickTourImage({}) === null);
}

/** 운영에서 실제로 http 를 주던 축제 — 진단 때 related 전수 http 로 확인된 케이스. */
const LIVE_IDS = [
  { id: '3368470', note: '경기미 디저트 페스타 — related 4건 전수 http 였음' },
  { id: '3026189', note: '리얼 트레저 페스티벌 — common.firstimage + images[] 7건 전부 http 였음' },
];

async function liveChecks(places: PlacesService) {
  console.log('\n=== 2부: 실 TourAPI 상세 응답(--live) ===');

  for (const { id, note } of LIVE_IDS) {
    const d = await places.detail(id, '15');
    const common = (d.common ?? {}) as Record<string, any>;

    const urls: string[] = [
      ...[common.firstimage, common.firstimage2].filter(Boolean),
      ...(d.images ?? []),
      ...(d.related ?? []).map((r) => r.img).filter(Boolean),
    ];
    const http = urls.filter((u) => String(u).toLowerCase().startsWith('http://'));

    check(
      `상세 ${id} 의 모든 이미지 URL 이 https (${note})`,
      http.length === 0,
      `검사 ${urls.length}건 / http 잔존 ${http.length}건${http.length ? ' → ' + http[0] : ''}`,
    );
  }
}

async function bootstrap() {
  const live = process.argv.includes('--live');
  pureChecks();

  if (live) {
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
    try {
      await liveChecks(app.get(PlacesService));
    } finally {
      await app.close();
    }
  } else {
    console.log('\n(2부 생략 — 실 TourAPI 검사는 --live 로 실행)');
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  if (fail > 0) process.exitCode = 1;
}

bootstrap().catch((e) => {
  console.error(e);
  process.exit(1);
});
