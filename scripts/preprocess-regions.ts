/**
 * AI-DATA-001 — 지역 마스터 전처리.
 *
 * ① 시·도/시·군·구를 region_id 로 통합 관리(관광권역은 별도 레벨 없이 시·도 단위를 그대로 사용 — 결정).
 * ② 한국관광공사 TourAPI(areaCode2)와 카카오맵(coord2regioncode)의 지역 코드를 region_id 에 매핑.
 * ③ 시·도 간 인접 지역 관계 + 콜드스타트 유사지역 추천 허용 여부를 저장.
 * ④ 지역명 변경(예: 시·군 통합으로 사라진 옛 지명)을 RegionAlias 로 정규화.
 *
 * 다른 scripts/try-course-*.ts 와 동일한 패턴(Nest DI 미사용, 순수 fetch + 별도 PrismaClient)을 따름 —
 * 이 저장소의 스크립트는 서버 부트스트랩 없이 독립 실행되는 게 관례.
 *
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함):
 *   npm run region:preprocess                    # 시·도 + 시·군·구 + 인접관계 + 지역명 별칭
 *   npm run region:preprocess -- --withKakao      # 위 + 카카오 좌표→행정구역 매핑(시군구당 1회 호출, 쿼터 소모 큼)
 *   npm run region:preprocess -- --sido=35        # 특정 시·도만(개발/검증용)
 */
import 'dotenv/config';
import { PrismaClient, RegionLevel, RegionSource } from '@prisma/client';

const TOUR_KEY = process.env.TOUR_API_KEY!;
const TOUR_BASE = 'https://apis.data.go.kr/B551011/KorService2';
const KAKAO_KEY = process.env.KAKAO_REST_KEY;
const KAKAO_BASE = 'https://dapi.kakao.com/v2/local';

// 별도 PrismaClient 로 PGlite 공유 연결에 붙을 때 prepared-statement 오염 방지(세션 메모리 참고 — try-course-full.ts 와 동일)
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}&pgbouncer=true` });

function parseArgs(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of process.argv.slice(2)) {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    if (m) out[m[1]] = m[2] ?? 'true';
  }
  return out;
}

interface TourItem {
  code: string;
  name: string;
  [k: string]: any;
}

async function callTour(op: string, params: Record<string, string | number | undefined>): Promise<{ totalCount: number; items: TourItem[] }> {
  if (!TOUR_KEY) throw new Error('.env 에 TOUR_API_KEY 가 없음');
  const qs = new URLSearchParams({ serviceKey: TOUR_KEY, MobileOS: 'ETC', MobileApp: 'Damgil', _type: 'json' });
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') qs.set(k, String(v));
  const res = await fetch(`${TOUR_BASE}/${op}?${qs.toString()}`, { signal: AbortSignal.timeout(20000) });
  const json = JSON.parse(await res.text());
  const header = json?.response?.header;
  if (!header || header.resultCode !== '0000') throw new Error(`TourAPI ${op} 실패: ${header?.resultMsg ?? '응답 이상'}`);
  const body = json.response.body;
  const item = body?.items?.item;
  const items = !item ? [] : Array.isArray(item) ? item : [item];
  return { totalCount: body?.totalCount ?? 0, items };
}

interface KakaoRegionDoc {
  region_type: 'H' | 'B';
  code: string;
  address_name: string;
  region_1depth_name: string;
  region_2depth_name: string;
}

async function coord2RegionCode(x: string, y: string): Promise<KakaoRegionDoc[]> {
  if (!KAKAO_KEY) throw new Error('.env 에 KAKAO_REST_KEY 가 없음');
  const qs = new URLSearchParams({ x, y, input_coord: 'WGS84' });
  const res = await fetch(`${KAKAO_BASE}/geo/coord2regioncode.json?${qs.toString()}`, {
    headers: { Authorization: `KakaoAK ${KAKAO_KEY}` },
    signal: AbortSignal.timeout(8000),
  });
  const json = JSON.parse(await res.text());
  if (!res.ok) throw new Error(`Kakao coord2regioncode 실패: ${json?.message ?? res.status}`);
  return json?.documents ?? [];
}

const sidoRegionId = (code: string) => `sido:${code}`;
const sggRegionId = (sidoCode: string, sggCode: string) => `sgg:${sidoCode}_${sggCode}`;

// TourAPI 호환 데이터에는 남아 있지만 현재 서비스 Region에서는 사용하지 않는 폐지 행정구역.
const EXCLUDED_TOUR_SGG_CODES = new Set([
  '39_1',
  '39_2',
]);

/** ① + ② 시·도 수집 → Region + tour 매핑. */
async function upsertSido(): Promise<TourItem[]> {
  const { items } = await callTour('areaCode2', { numOfRows: '30', pageNo: '1' });
  for (const sido of items) {
    const id = sidoRegionId(sido.code);
    await prisma.region.upsert({
      where: { id },
      create: { id, level: RegionLevel.sido, name: sido.name },
      update: { name: sido.name },
    });
    await prisma.regionExternalMapping.upsert({
      where: { source_externalCode: { source: RegionSource.tour, externalCode: sido.code } },
      create: { regionId: id, source: RegionSource.tour, externalCode: sido.code, externalName: sido.name },
      update: { regionId: id, externalName: sido.name },
    });
  }
  console.log(`[①②] 시·도 ${items.length}건 적재`);
  return items;
}

/** ① + ② 시·군·구 수집(시·도별) → Region + tour 매핑. */
async function upsertSgg(sido: TourItem): Promise<TourItem[]> {
  const { items } = await callTour('areaCode2', { numOfRows: '50', pageNo: '1', areaCode: sido.code });
  const serviceItems: TourItem[] = [];
  for (const sgg of items) {
    const externalCode = `${sido.code}_${sgg.code}`;
    if (EXCLUDED_TOUR_SGG_CODES.has(externalCode)) {
      console.log(`  [①②-skip] ${sido.name} ${sgg.name}(${externalCode}): 폐지 행정구역 건너뜀`);
      continue;
    }
    const id = sggRegionId(sido.code, sgg.code);
    await prisma.region.upsert({
      where: { id },
      create: { id, level: RegionLevel.sgg, name: sgg.name, parentId: sidoRegionId(sido.code) },
      update: { name: sgg.name, parentId: sidoRegionId(sido.code) },
    });
    await prisma.regionExternalMapping.upsert({
      where: { source_externalCode: { source: RegionSource.tour, externalCode } },
      create: { regionId: id, source: RegionSource.tour, externalCode, externalName: sgg.name },
      update: { regionId: id, externalName: sgg.name },
    });
    serviceItems.push(sgg);
  }
  return serviceItems;
}

/**
 * ② 카카오 매핑 — 카카오 Local 은 지역 코드 전체 목록을 내려주는 엔드포인트가 없어서
 * (TourAPI areaCode2 같은 게 없음), 시·군·구 대표 좌표를 하나 구해 coord2regioncode 로 역질의하는
 * 우회 방식을 쓴다. 대표 좌표는 해당 시·군·구의 TourAPI 관광지 표본 몇 곳의 평균 좌표.
 * 시·군·구 수만큼 카카오 호출이 나가 쿼터 소모가 크므로 --withKakao 플래그로만 실행.
 */
async function mapKakaoForSgg(sido: TourItem, sgg: TourItem): Promise<void> {
  const id = sggRegionId(sido.code, sgg.code);
  const sample = await callTour('areaBasedList2', {
    numOfRows: '5',
    pageNo: '1',
    arrange: 'P',
    areaCode: sido.code,
    sigunguCode: sgg.code,
    contentTypeId: '12',
  }).catch(() => ({ totalCount: 0, items: [] as TourItem[] }));
  const coords = sample.items
    .map((it) => ({ x: Number(it.mapx), y: Number(it.mapy) }))
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!coords.length) {
    console.warn(`  [②-kakao] ${sido.name} ${sgg.name}: 대표좌표 없음(표본 0건) — 건너뜀`);
    return;
  }
  const x = coords.reduce((s, p) => s + p.x, 0) / coords.length;
  const y = coords.reduce((s, p) => s + p.y, 0) / coords.length;

  const docs = await coord2RegionCode(String(x), String(y)).catch((e) => {
    console.warn(`  [②-kakao] ${sido.name} ${sgg.name}: coord2regioncode 실패(${(e as Error).message}) — 건너뜀`);
    return [] as KakaoRegionDoc[];
  });
  // 법정동(B) 코드가 시군구 매핑엔 더 안정적(행정동 H 는 개편이 잦음) — 우선순위 B > H
  const doc = docs.find((d) => d.region_type === 'B') ?? docs[0];
  if (!doc) return;

  await prisma.regionExternalMapping.upsert({
    where: { source_externalCode: { source: RegionSource.kakao, externalCode: doc.code } },
    create: {
      regionId: id,
      source: RegionSource.kakao,
      externalCode: doc.code,
      externalName: `${doc.region_1depth_name} ${doc.region_2depth_name}`,
    },
    update: { regionId: id, externalName: `${doc.region_1depth_name} ${doc.region_2depth_name}` },
  });
}

// ③ 시·도 인접관계(수동 큐레이션 — 지리적 인접에 대응하는 공식 API가 없어 결정 M(RegionSimilarityOverride)과
// 같은 방식으로 유지보수). 이름 부분일치로 런타임에 region_id 를 찾는다(정식명칭 표기가 바뀌어도 안전).
// 제주는 육지와 인접하지 않아 목록에 없음 — 콜드스타트 유사지역은 RegionSimilarityOverride/코사인 유사도가 담당.
/**
 * 시·도 코드(TourAPI areaCode) — **이름이 아니라 코드로 매칭한다.**
 *
 * 예전에는 '충북'·'경남' 같은 축약명 조각으로 `name.includes(fragment)` 매칭을 했는데, TourAPI 가
 * 주는 정식명은 '충청북도'·'경상남도'라 조각이 안 들어 있어 28쌍 중 21쌍이 조용히 스킵됐다
 * (2026-09-04 운영 실측: 인접관계가 14행만 적재됨). '전북'만 우연히 맞았는데 그건 명칭이
 * '전북특별자치도'로 바뀐 덕이었다 — 이름 기반 매칭이 얼마나 불안정한지 보여주는 사례다.
 * areaCode 는 명칭 개편(강원도→강원특별자치도, 전라북도→전북특별자치도)과 무관하게 고정이다.
 */
const SIDO_CODE = {
  서울: '1', 인천: '2', 대전: '3', 대구: '4', 광주: '5', 부산: '6', 울산: '7', 세종: '8',
  경기: '31', 강원: '32', 충북: '33', 충남: '34', 경북: '35', 경남: '36',
  전북: '37', 전남: '38', 제주: '39',
} as const;

/** 육로로 맞닿은 시·도 쌍(제주는 섬이라 인접 없음). 코드로 저장해 명칭 변경에 영향받지 않는다. */
const SIDO_ADJACENCY: [string, string][] = [
  [SIDO_CODE.서울, SIDO_CODE.인천],
  [SIDO_CODE.서울, SIDO_CODE.경기],
  [SIDO_CODE.인천, SIDO_CODE.경기],
  [SIDO_CODE.경기, SIDO_CODE.강원],
  [SIDO_CODE.경기, SIDO_CODE.충북],
  [SIDO_CODE.경기, SIDO_CODE.충남],
  [SIDO_CODE.강원, SIDO_CODE.충북],
  [SIDO_CODE.강원, SIDO_CODE.경북],
  [SIDO_CODE.충북, SIDO_CODE.충남],
  [SIDO_CODE.충북, SIDO_CODE.대전],
  [SIDO_CODE.충북, SIDO_CODE.세종],
  [SIDO_CODE.충북, SIDO_CODE.경북],
  [SIDO_CODE.충북, SIDO_CODE.전북],
  [SIDO_CODE.충남, SIDO_CODE.대전],
  [SIDO_CODE.충남, SIDO_CODE.세종],
  [SIDO_CODE.충남, SIDO_CODE.전북],
  [SIDO_CODE.대전, SIDO_CODE.세종],
  [SIDO_CODE.세종, SIDO_CODE.전북],
  [SIDO_CODE.전북, SIDO_CODE.전남],
  [SIDO_CODE.전북, SIDO_CODE.경남],
  [SIDO_CODE.전북, SIDO_CODE.경북],
  [SIDO_CODE.전남, SIDO_CODE.광주],
  [SIDO_CODE.전남, SIDO_CODE.경남],
  [SIDO_CODE.경북, SIDO_CODE.대구],
  [SIDO_CODE.경북, SIDO_CODE.경남],
  [SIDO_CODE.경북, SIDO_CODE.울산],
  [SIDO_CODE.경남, SIDO_CODE.부산],
  [SIDO_CODE.경남, SIDO_CODE.울산],
  [SIDO_CODE.경남, SIDO_CODE.대구],
  [SIDO_CODE.대구, SIDO_CODE.울산],
];

async function seedAdjacency(sidoList: TourItem[]): Promise<void> {
  const byCode = new Map(sidoList.map((s) => [s.code, s]));
  const nameOf = (code: string) => byCode.get(code)?.name ?? `code=${code}`;
  let inserted = 0;
  for (const [a, b] of SIDO_ADJACENCY) {
    const sidoA = byCode.get(a);
    const sidoB = byCode.get(b);
    if (!sidoA || !sidoB) {
      // 코드 기반이라 여기 걸리면 TourAPI 가 그 시·도를 아예 안 준 것(명칭 변경이 아니라 목록 누락).
      console.warn(`  [③] 인접쌍 '${nameOf(a)}-${nameOf(b)}' — TourAPI 시·도 목록에 없음, 건너뜀`);
      continue;
    }
    const idA = sidoRegionId(sidoA.code);
    const idB = sidoRegionId(sidoB.code);
    for (const [from, to] of [
      [idA, idB],
      [idB, idA],
    ]) {
      await prisma.regionAdjacency.upsert({
        where: { regionId_adjacentRegionId: { regionId: from, adjacentRegionId: to } },
        create: { regionId: from, adjacentRegionId: to, coldStartAllowed: true, note: '지리적 인접(자동 시드)' },
        update: {},
      });
      inserted++;
    }
  }
  console.log(`[③] 시·도 인접관계 ${inserted}행 적재`);
}

// ④ 지역명 변경/폐지 예시(시·군 통합) — 실제로는 QA/기획 쪽에서 확인되는 대로 계속 늘려나갈 목록.
// alias → (상위 시·도 이름 조각, 매핑 대상 시·군·구 또는 시·도 이름 조각). 대상이 시·도 자체인 경우
// targetSggFragment 를 생략(세종특별자치시처럼 옛 군 전체가 시·도급으로 승격된 사례).
const REGION_ALIASES: { alias: string; sidoCode: string; targetSggFragment?: string }[] = [
  { alias: '청원군', sidoCode: SIDO_CODE.충북, targetSggFragment: '청주' }, // 2014 청주시-청원군 통합
  { alias: '연기군', sidoCode: SIDO_CODE.세종 }, // 2012 연기군 전역이 세종특별자치시로 승격
];

async function seedAliases(sidoList: TourItem[]): Promise<void> {
  let inserted = 0;
  for (const a of REGION_ALIASES) {
    const sido = sidoList.find((s) => s.code === a.sidoCode);
    if (!sido) {
      console.warn(`  [④] 별칭 '${a.alias}': 시·도 코드 ${a.sidoCode} 가 TourAPI 목록에 없음 — 건너뜀`);
      continue;
    }
    let regionId: string;
    if (a.targetSggFragment) {
      const sgg = await prisma.region.findFirst({
        where: { level: RegionLevel.sgg, parentId: sidoRegionId(sido.code), name: { contains: a.targetSggFragment } },
      });
      if (!sgg) {
        console.warn(`  [④] 별칭 '${a.alias}': '${sido.name} ${a.targetSggFragment}' 시·군·구 매칭 실패 — 건너뜀`);
        continue;
      }
      regionId = sgg.id;
    } else {
      regionId = sidoRegionId(sido.code);
    }
    await prisma.regionAlias.upsert({
      where: { alias: a.alias },
      create: { alias: a.alias, regionId },
      update: { regionId },
    });
    inserted++;
  }
  console.log(`[④] 지역명 별칭 ${inserted}건 적재`);
}

async function main() {
  const args = parseArgs();
  const onlySido = args.sido;
  const withKakao = args.withKakao === 'true';

  console.log('=== ①② 시·도 수집 ===');
  const sidoList = await upsertSido();
  const targetSido = onlySido ? sidoList.filter((s) => s.code === onlySido) : sidoList;

  console.log(`\n=== ①② 시·군·구 수집 (대상 시·도 ${targetSido.length}곳) ===`);
  for (const sido of targetSido) {
    const sggList = await upsertSgg(sido);
    console.log(`  ${sido.name}(${sido.code}): 시·군·구 ${sggList.length}건`);

    if (withKakao) {
      for (const sgg of sggList) {
        await mapKakaoForSgg(sido, sgg);
      }
      console.log(`  ${sido.name}: 카카오 매핑 완료`);
    }
  }

  console.log('\n=== ③ 인접 지역 관계 ===');
  await seedAdjacency(sidoList);

  console.log('\n=== ④ 지역명 정규화(별칭) ===');
  await seedAliases(sidoList);

  const [regionCount, mappingCount, adjacencyCount, aliasCount] = await Promise.all([
    prisma.region.count(),
    prisma.regionExternalMapping.count(),
    prisma.regionAdjacency.count(),
    prisma.regionAlias.count(),
  ]);
  console.log(`\n완료 — regions=${regionCount} mappings=${mappingCount} adjacencies=${adjacencyCount} aliases=${aliasCount}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
