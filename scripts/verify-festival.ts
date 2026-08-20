/**
 * 축제 상세 정리 검증(2026-08-20) — 별칭 라우트·상세 DTO 문서화·목록 페이지네이션/status 필드가
 * 실제로 동작하고 기존 계약이 안 깨졌는지 실 Nest HTTP 서버(main.ts 와 동일 부트스트랩)로 확인한다.
 *
 * 커버 범위:
 *  - GET /festivals/{contentId}(신규 별칭)가 GET /places/{contentId}?contentTypeId=15 와 완전히 같은
 *    데이터를 주는지(위임이 제대로 됐는지 — 같은 캐시키를 공유하므로 값이 정확히 일치해야 함)
 *  - 목록 응답에 items[].status 가 붙고, 그 값이 각 item 의 eventstartdate/eventenddate 와 정합한지
 *  - festivalStatus() 경계값(시작 전날/시작일/종료일/종료 다음날/날짜없음) — 실데이터로는 특정
 *    경계를 만들 수 없어 순수 함수로 직접 검증
 *  - page/pageSize 로 다른 페이지가 나오고 total/hasNext 가 맞는지
 *  - 기존 무회귀: /festivals 의 totalCount·items 유지, /places/{id} 상세 그대로
 *  - Swagger(/docs-json)에 축제 DTO 필드가 실제로 노출되는지
 *
 * ⚠️ TourAPI 실호출이 필요하다(일일 900회 쿼터 공유) — 호출 수를 최소화하려고 상세는 1건만,
 * 목록은 페이지 2개만 조회한다. 같은 파라미터 재조회는 Redis 캐시(6h/7d)로 흡수된다.
 * 사용법 (backend/ 디렉터리에서): npm run festival:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('festival:verify');

import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from '../src/app.module';
import { festivalStatus, kstTodayYmd } from '../src/modules/places/places.service';

(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

const PORT = 3191; // refresh-token(3192)·account-deletion(3193)·settings(3194)·profile(3195)·trips(3196) 과 안 겹침
const BASE = `http://127.0.0.1:${PORT}`;

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

async function hit(path: string) {
  const res = await fetch(`${BASE}${path}`);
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
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  // main.ts 와 동일하게 Swagger 문서를 만들어 DTO 노출 여부를 실제 스펙으로 확인
  const swaggerDoc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('verify').setVersion('0.0.0').build());
  await app.listen(PORT);

  try {
    // ── 순수 함수 경계값(실데이터로는 못 만드는 케이스) ──
    check('status 경계 — 시작 전날은 upcoming', festivalStatus('20260820', '20260825', '20260819') === 'upcoming');
    check('status 경계 — 시작 당일은 ongoing', festivalStatus('20260820', '20260825', '20260820') === 'ongoing');
    check('status 경계 — 기간 중은 ongoing', festivalStatus('20260820', '20260825', '20260822') === 'ongoing');
    check('status 경계 — 종료 당일은 ongoing(아직 안 끝남)', festivalStatus('20260820', '20260825', '20260825') === 'ongoing');
    check('status 경계 — 종료 다음날은 ended', festivalStatus('20260820', '20260825', '20260826') === 'ended');
    check('status 경계 — 날짜 없으면 unknown', festivalStatus(undefined, '20260825', '20260822') === 'unknown' && festivalStatus('20260820', undefined, '20260822') === 'unknown');
    check('KST 오늘이 YYYYMMDD 8자리', /^\d{8}$/.test(kstTodayYmd()), `today=${kstTodayYmd()}`);

    // ── 목록: 기존 계약 유지 + 신규 필드 ──
    const list = await hit('/api/v1/festivals?rows=5');
    check('GET /festivals 200', list.status === 200, `status=${list.status}`);
    check('기존 무회귀 — totalCount 유지', typeof list.json?.totalCount === 'number', `totalCount=${list.json?.totalCount}`);
    check('기존 무회귀 — items 배열 유지', Array.isArray(list.json?.items), `len=${list.json?.items?.length}`);
    check('신규 — total 이 totalCount 와 동일', list.json?.total === list.json?.totalCount, `total=${list.json?.total} totalCount=${list.json?.totalCount}`);
    check('신규 — hasNext 계산됨(5건 요청, 전체가 5 초과면 true)', typeof list.json?.hasNext === 'boolean' && list.json.hasNext === 5 < list.json.totalCount, `hasNext=${list.json?.hasNext} total=${list.json?.totalCount}`);

    const items: any[] = list.json?.items ?? [];
    check('신규 — 모든 item 에 status 필드', items.length > 0 && items.every((i) => typeof i.status === 'string'), `statuses=${items.map((i) => i.status).join(',')}`);

    const today = kstTodayYmd();
    const statusConsistent = items.every((i) => i.status === festivalStatus(i.eventstartdate, i.eventenddate, today));
    check(
      'status 값이 각 item 의 실제 날짜와 정합',
      statusConsistent,
      items.map((i) => `${i.eventstartdate}~${i.eventenddate}:${i.status}`).join(' | '),
    );
    check(
      'TourAPI 기본 조회 특성상 ended 는 안 나옴(ongoing/upcoming 만)',
      items.every((i) => i.status === 'ongoing' || i.status === 'upcoming'),
      `statuses=${[...new Set(items.map((i) => i.status))].join(',')}`,
    );

    // ── 페이지네이션 ──
    const page1 = await hit('/api/v1/festivals?pageSize=3&page=1');
    const page2 = await hit('/api/v1/festivals?pageSize=3&page=2');
    const ids1 = (page1.json?.items ?? []).map((i: any) => i.contentid);
    const ids2 = (page2.json?.items ?? []).map((i: any) => i.contentid);
    check('pageSize=3 → 3건', ids1.length === 3, `count=${ids1.length}`);
    check('page=2 는 page=1 과 다른 항목', ids1.length > 0 && ids2.length > 0 && ids1.every((id: string) => !ids2.includes(id)), `p1=${ids1.join(',')} p2=${ids2.join(',')}`);
    check('page=1 hasNext=true(전체가 3 초과)', page1.json?.hasNext === true, `hasNext=${page1.json?.hasNext} total=${page1.json?.total}`);

    // ── 별칭 상세 == 기존 places 상세 ──
    const sampleId = items[0]?.contentid;
    const alias = await hit(`/api/v1/festivals/${sampleId}`);
    const original = await hit(`/api/v1/places/${sampleId}?contentTypeId=15`);
    check('GET /festivals/{contentId} 200', alias.status === 200, `status=${alias.status} id=${sampleId}`);
    check('별칭이 기존 places 상세와 완전히 동일한 데이터', JSON.stringify(alias.json) === JSON.stringify(original.json), `aliasKeys=${Object.keys(alias.json ?? {}).join(',')}`);
    check(
      '축제 상세에 축제 전용 intro 필드 존재(eventstartdate/eventplace 등)',
      alias.json?.intro != null && 'eventstartdate' in alias.json.intro && 'eventenddate' in alias.json.intro,
      `introKeys=${Object.keys(alias.json?.intro ?? {}).length}개`,
    );
    check('상세 응답 구조 무회귀(common/intro/images/related/course)', ['common', 'intro', 'images', 'related', 'course'].every((k) => k in (alias.json ?? {})), `keys=${Object.keys(alias.json ?? {}).join(',')}`);

    // ── 기존 place 상세 무회귀(축제가 아닌 일반 관광지) ──
    const placeDetail = await hit('/api/v1/places/126508?contentTypeId=12'); // 경복궁
    check('기존 무회귀 — /places/{id}?contentTypeId=12 정상', placeDetail.status === 200 && placeDetail.json?.common != null, `status=${placeDetail.status} title=${placeDetail.json?.common?.title}`);

    // ── Swagger 노출 ──
    const schemas = (swaggerDoc as any).components?.schemas ?? {};
    check('Swagger 에 FestivalDetailResponseDto 등록', !!schemas.FestivalDetailResponseDto);
    check('Swagger 에 FestivalIntroDto 등록 + 축제 필드 문서화', !!schemas.FestivalIntroDto && !!schemas.FestivalIntroDto.properties?.eventstartdate && !!schemas.FestivalIntroDto.properties?.usetimefestival, `props=${Object.keys(schemas.FestivalIntroDto?.properties ?? {}).length}개`);
    check('Swagger 에 FestivalCommonDto 등록', !!schemas.FestivalCommonDto && !!schemas.FestivalCommonDto.properties?.overview, `props=${Object.keys(schemas.FestivalCommonDto?.properties ?? {}).length}개`);
    check('Swagger 에 FestivalListResponseDto(total/hasNext) 등록', !!schemas.FestivalListResponseDto?.properties?.total && !!schemas.FestivalListResponseDto?.properties?.hasNext);

    const paths = (swaggerDoc as any).paths ?? {};
    check('Swagger 에 /festivals/{contentId} 경로 등록', !!paths['/api/v1/festivals/{contentId}']?.get, `paths=${Object.keys(paths).filter((p) => p.includes('festival')).join(', ')}`);
  } finally {
    await app.close();
  }

  console.log(`\n${pass}/${pass + fail} 통과`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
