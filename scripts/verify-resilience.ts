/**
 * AI-SRV-012 완료기준 검증 — "외부 API 장애 상황에서도 가능한 범위의 장소 검색과 코스 생성을 제공한다."
 * 실제 PlacesService/CoursesService/RecommendService 를 Nest 애플리케이션 컨텍스트로 띄워서 검증한다
 * (재구현 아님). global.fetch 를 호스트별로 가로채 TourAPI/카카오 장애를 시뮬레이션 — 각 시나리오
 * 끝나면 즉시 원복해서 다른 시나리오를 오염시키지 않는다.
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있고 npm run places:verify 로 place_cache 에 area=35
 * 데이터가 어느 정도 쌓여있어야 함 — 이미 이전 세션에서 실 HTTP 트래픽으로 채워짐): npm run resilience:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('resilience:verify');
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PlacesService } from '../src/modules/places/places.service';
import { CoursesService } from '../src/modules/courses/courses.service';
import { RecommendService } from '../src/modules/recommend/recommend.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { ExternalApiStatsService } from '../src/common/external-stats/external-api-stats.service';
import { RedisService } from '../src/redis/redis.service';

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

const REAL_FETCH = global.fetch;

/**
 * host 가 걸리면 실패(또는 행) 시뮬레이션, 아니면 실제 fetch 로 통과.
 * 'hang' 모드는 AbortSignal.timeout() 의 내부 타이머가 Node 에서 unref 라(그것만 믿으면 이벤트루프에
 * "살아있는 일"이 하나도 없다고 보고 스크립트가 조용히 먼저 끝나버림 — 실제로 겪은 문제) 별도 ref 된
 * setTimeout 을 안전망으로 같이 걸어 프로세스가 중간에 죽지 않게 한다.
 */
function patchFetch(failHost: string, mode: 'reject' | 'hang' = 'reject') {
  global.fetch = ((url: string, init?: RequestInit) => {
    if (String(url).includes(failHost)) {
      if (mode === 'reject') return Promise.reject(new Error(`시뮬레이션된 장애: ${failHost}`));
      return new Promise((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined;
        const keepAlive = setTimeout(() => reject(new Error('The operation was aborted(안전망 타이머)')), 6000); // ref 됨 — 이벤트루프 유지
        signal?.addEventListener('abort', () => {
          clearTimeout(keepAlive);
          reject(new Error('The operation was aborted'));
        });
      });
    }
    return REAL_FETCH(url as any, init as any);
  }) as typeof fetch;
}

function restoreFetch() {
  global.fetch = REAL_FETCH;
}

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const places = app.get(PlacesService);
  const courses = app.get(CoursesService);
  const recommend = app.get(RecommendService);
  const prisma = app.get(PrismaService);
  const stats = app.get(ExternalApiStatsService);

  // ── 스위트 전제: 콜드 캐시 ───────────────────────────────────────────────
  // 이 스크립트는 "외부 API 가 죽으면 place_cache 폴백으로 degraded 결과를 준다"를 검증하는데,
  // 직전에 돌아간 스위트(예: places:verify)가 같은 키를 데워 놨으면 cache.wrap 이 캐시를 반환해
  // **fetch 자체를 안 타고** degraded 플래그도 안 붙는다 → 폴백 단언이 순서 때문에 실패한다.
  // 실제로 순차 실행 시 항상 1건이 빨간불이었다. 그래서 스위트가 스스로 전제를 보장한다.
  // ⚠️ 폴백 로직을 무력화하는 게 아니라 **캐시만 비워 정상 경로가 타게** 하는 것이다.
  // quota 카운터(tour:quota·kakao:quota)와 bull 큐 키는 보존한다 — 지우면 쿼터 집계·큐가 망가진다.
  // ⚠️ RedisService 는 lazyConnect + enableOfflineQueue:false 라 **연결 전에 명령을 보내면
  // "Stream isn't writeable" 로 던진다.** ping() 이 필요 시 connect() 해 주므로 먼저 부른다.
  // 캐시 비우기에 실패해도 스위트를 죽이지 않는다(Redis 없이 돌리는 환경도 있다) — 대신 경고만 남긴다.
  const redis = app.get(RedisService);
  try {
    const connected = await redis.ping();
    if (!connected) {
      console.log('  (캐시 격리: Redis 연결 불가 — flush 생략. 캐시가 없으니 콜드 캐시 전제는 자동 충족)');
    } else {
      const cacheKeys = (await redis.client.keys('*')).filter(
        (k: string) => /^(tour|kakao):/.test(k) && !k.includes(':quota'),
      );
      if (cacheKeys.length) await redis.client.del(...cacheKeys);
      console.log(`  (캐시 격리: 외부 API 캐시 ${cacheKeys.length}개 flush — quota 카운터·bull 큐는 보존)`);
    }
  } catch (e) {
    console.log(`  (캐시 격리 실패 — 계속 진행: ${(e as Error).message})`);
  }

  const before = await stats.todaySnapshot();

  // ── 1) TourAPI 완전 장애 시뮬 → 코스가 place_cache 후보로 (가능한 범위) 생성 + degraded/notice ──
  patchFetch('apis.data.go.kr');
  let courseUnderTourDown: Awaited<ReturnType<typeof courses.generate>> | null = null;
  let tourDownThrew = false;
  try {
    courseUnderTourDown = await courses.generate(1n, { area: 35, days: 1, transport: 'car', mustInclude: ['첨성대'] } as any);
  } catch (e) {
    tourDownThrew = true;
    console.error('  (예상치 못한 예외)', (e as Error).message);
  }
  restoreFetch();
  check('TourAPI 완전 장애여도 코스 생성이 크래시 안 남(resolveKeyword 경로 포함)', !tourDownThrew);
  check('TourAPI 장애 시에도 place_cache 폴백으로 코스 아이템이 나옴(완전 0건 아님)', (courseUnderTourDown?.items.length ?? 0) > 0, `items=${courseUnderTourDown?.items.length}`);
  check('TourAPI 장애 notice 에 저하 안내가 포함됨', !!courseUnderTourDown?.notice?.includes('TourAPI'), `notice="${courseUnderTourDown?.notice}"`);

  // ── 2) 카카오 장애 시뮬 → 카페 없이 코스 완성 + notice ──────────────────────────────
  patchFetch('dapi.kakao.com');
  let courseUnderKakaoDown: Awaited<ReturnType<typeof courses.generate>> | null = null;
  let kakaoDownThrew = false;
  try {
    courseUnderKakaoDown = await courses.generate(1n, { area: 35, days: 1, transport: 'car' } as any);
  } catch (e) {
    kakaoDownThrew = true;
    console.error('  (예상치 못한 예외)', (e as Error).message);
  }
  restoreFetch();
  const cafeOrFoodItems = (courseUnderKakaoDown?.items as any[] | undefined)?.filter((i) => i.lane === 'cafe' || i.lane === 'food') ?? [];
  check('카카오 장애여도 코스 생성이 크래시 안 남', !kakaoDownThrew);
  check('카카오 장애 시 카페/식당 없이도 코스가 완성됨(전체 실패 아님)', (courseUnderKakaoDown?.items.length ?? 0) > 0, `items=${courseUnderKakaoDown?.items.length}`);
  check('카카오 장애 시 카페/식당 lane 이 실제로 0건', cafeOrFoodItems.length === 0, `cafe/food=${cafeOrFoodItems.length}`);
  check('카카오 장애 notice 에 저하 안내가 포함됨', !!courseUnderKakaoDown?.notice?.includes('카카오'), `notice="${courseUnderKakaoDown?.notice}"`);

  // ── 3) TourAPI 장애 시 장소 검색(search)·상세(detail) 도 place_cache 폴백 ──────────────
  patchFetch('apis.data.go.kr');
  const fallbackSearch = await places.search('경포호수광장', '12', '5');
  check('TourAPI 장애 시 search() 가 place_cache 폴백(degraded)으로 결과 반환', fallbackSearch.degraded === true && fallbackSearch.items.length > 0, `items=${fallbackSearch.items.length}`);
  const fallbackDetail = await places.detail('3454461', '12').catch((e) => e);
  check(
    'TourAPI 장애 시 detail() 도 place_cache 폴백(degraded)으로 반환',
    (fallbackDetail as any)?.degraded === true && (fallbackDetail as any)?.common?.title === '경포호수광장',
    `title=${(fallbackDetail as any)?.common?.title}`,
  );
  restoreFetch();

  // ── 4) 타임아웃이 무한대기 안 하고 abort→재시도→(폴백)으로 마무리되는지 ─────────────────
  patchFetch('apis.data.go.kr', 'hang');
  const startedAt = Date.now();
  const hangResult = await places.search('타임아웃테스트', '12', '5');
  const elapsedMs = Date.now() - startedAt;
  restoreFetch();
  check(
    '타임아웃(5s)×재시도(최대3회)여도 무한대기 없이 끝남(약 15.9s 이내)',
    elapsedMs < 20000,
    `elapsed=${elapsedMs}ms`,
  );
  check('타임아웃 이후에도 결과는 반환됨(폴백, degraded)', hangResult.degraded === true);

  // ── 5) 일일 카운터·에러율 증가 확인 ──────────────────────────────────────────────
  const after = await stats.todaySnapshot();
  const beforeTour = before.find((s) => s.service === 'tour')!;
  const afterTour = after.find((s) => s.service === 'tour')!;
  const beforeKakao = before.find((s) => s.service === 'kakao')!;
  const afterKakao = after.find((s) => s.service === 'kakao')!;
  check('tour 일일 호출수 증가', afterTour.callCount > beforeTour.callCount, `${beforeTour.callCount}→${afterTour.callCount}`);
  check('tour 일일 에러수 증가(장애 시뮬 반영)', afterTour.errorCount > beforeTour.errorCount, `${beforeTour.errorCount}→${afterTour.errorCount}`);
  check('kakao 일일 호출수 증가', afterKakao.callCount > beforeKakao.callCount, `${beforeKakao.callCount}→${afterKakao.callCount}`);
  check('/health 스냅샷과 동일 소스(에러율 계산 일관)', afterTour.errorRate === Math.round((afterTour.errorCount / afterTour.callCount) * 1000) / 1000);

  // ── 6) 정상 상황 무회귀 — 기존 추천/코스 스모크 ────────────────────────────────────
  const normalCourse = await courses.generate(1n, { area: 35, days: 1, transport: 'car' } as any);
  check('정상 상황 코스 생성 무회귀(5곳)', normalCourse.items.length === 5, `items=${normalCourse.items.length}`);
  check('정상 상황엔 degraded notice 없음', !normalCourse.notice?.includes('일부 정보가 제한된'), `notice="${normalCourse.notice}"`);
  const normalRecommend = await recommend.recommend(1n, { area: 35 });
  check('정상 상황 추천 무회귀(1건 이상)', normalRecommend.items.length > 0, `items=${normalRecommend.items.length}`);

  // 테스트로 만든 코스 정리(계정삭제 없이 직접 삭제 — 참조데이터 오염 방지 목적, 흔적 안 남기기)
  await prisma.course.deleteMany({ where: { userId: 1n, createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) } } });

  console.log(`\n${pass}/${pass + fail} 통과`);
  await app.close();
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  restoreFetch();
  console.error(e);
  process.exitCode = 1;
});
