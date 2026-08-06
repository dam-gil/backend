/**
 * AI-DATA-003 ②④⑤⑥⑧ — 정기 배치로 수집하는 장소(관광지·문화시설·체험(레포츠)·쇼핑·숙박 5종).
 * 음식점·카페는 배치 대상이 아니다(③ — 변경이 잦아 검색/추천 후보 생성 시 실시간 조회가 기본. 실제
 * 코스에 포함될 때 place-master.service.ts ensurePlace() 로 그때 Place Master 에 연결된다).
 *
 * scripts/preprocess-regions.ts 와 동일한 패턴(Nest DI 미사용, 순수 fetch + 별도 PrismaClient) —
 * region_id 매핑은 preprocess-regions.ts 가 먼저 채워놨다는 전제로 조회만 한다(먼저 실행 필요).
 *
 * ⑥ 정규화는 src/modules/places/place-normalizer.ts 의 normalizeTourPlace 하나만 거친다 — 실시간
 * 경로(courses.service.ts → place-master.service.ts)와 같은 함수를 재사용해서 배치·실시간 두 경로가
 * 서로 다른 모양으로 갈라지지 않게 한다.
 *
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함):
 *   npm run place:preprocess -- --area=35            # 5종 전부
 *   npm run place:preprocess -- --area=35 --rows=50   # 유형별 수집 개수(기본 30)
 *   npm run place:preprocess -- --area=35 --sido=35   # (--sido 는 --area 의 별칭, 문서용)
 */
import 'dotenv/config';
import { PlaceCategoryCode, PlaceMatchType, PlaceOptimizationRole, PlaceSource, PlaceStatus, PrismaClient, RegionSource } from '@prisma/client';
import { normalizeTourPlace } from '../src/modules/places/place-normalizer';
import { computeContentHash } from '../src/modules/places/place-dedup';

const TOUR_KEY = process.env.TOUR_API_KEY!;
const TOUR_BASE = 'https://apis.data.go.kr/B551011/KorService2';

// 별도 PrismaClient — PGlite 공유 연결에 붙을 때 prepared-statement 오염 방지(세션 메모리 참고, 다른 scripts/* 와 동일)
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}&pgbouncer=true` });

function parseArgs(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of process.argv.slice(2)) {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    if (m) out[m[1]] = m[2] ?? 'true';
  }
  return out;
}

interface TourPlaceItem {
  contentid: string;
  contenttypeid: string;
  title: string;
  addr1?: string;
  mapx?: string;
  mapy?: string;
  cat1?: string;
  cat2?: string;
  cat3?: string;
  firstimage?: string;
  firstimage2?: string;
  sigungucode?: string;
  modifiedtime?: string; // "YYYYMMDDHHmmss"
  [k: string]: any;
}

async function callTour(op: string, params: Record<string, string | number | undefined>): Promise<{ totalCount: number; items: TourPlaceItem[] }> {
  if (!TOUR_KEY) throw new Error('.env 에 TOUR_API_KEY 가 없음');
  const qs = new URLSearchParams({ serviceKey: TOUR_KEY, MobileOS: 'ETC', MobileApp: 'Triplog', _type: 'json' });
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

// AI-DATA-003 ②: 관광지(12)·문화시설(14)·체험=레포츠(28)·쇼핑(38)·숙박(32) — 정기 배치 대상 5종.
// 15(축제)·39(음식점)은 대상 아님(39는 애초에 recommend/course 후보에서도 제외되는 결정 S-1/S-3 과 정합).
const TOUR_BATCH_TYPES = ['12', '14', '28', '32', '38'];

function parseTourDate(raw?: string): Date | undefined {
  if (!raw || raw.length < 14) return undefined;
  const y = Number(raw.slice(0, 4));
  const mo = Number(raw.slice(4, 6));
  const d = Number(raw.slice(6, 8));
  const h = Number(raw.slice(8, 10));
  const mi = Number(raw.slice(10, 12));
  const s = Number(raw.slice(12, 14));
  const date = new Date(y, mo - 1, d, h, mi, s);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** region_external_mappings 조회 — 시·군·구 매핑 있으면 그걸로, 없으면 시·도 단위로 폴백. */
async function resolveRegionId(areaCode: string, sigunguCode?: string): Promise<string | null> {
  if (sigunguCode) {
    const sgg = await prisma.regionExternalMapping.findUnique({
      where: { source_externalCode: { source: RegionSource.tour, externalCode: `${areaCode}_${sigunguCode}` } },
    });
    if (sgg) return sgg.regionId;
  }
  const sido = await prisma.regionExternalMapping.findUnique({
    where: { source_externalCode: { source: RegionSource.tour, externalCode: areaCode } },
  });
  return sido?.regionId ?? null;
}

// AI-DATA-003 ④ — cat1/cat2/cat3 → 카테고리명/경로. TourAPI categoryCode2 는 계단식 조회(파라미터
// 없으면 cat1 목록, cat1 주면 cat2 목록, cat1+cat2 주면 cat3 목록) — places.service.ts
// resolveCategoryPath() 와 동일한 방식이지만 스크립트는 Nest DI/CacheService 가 없어 여기선
// 프로세스 로컬 Map 으로 캐싱한다(한 번 실행 동안만 유효, 매 실행마다 다시 조회 — 배치 실행 빈도가
// 낮아 충분).
const categoryCache = new Map<string, TourPlaceItem[]>();
async function categoryChildren(cat1?: string, cat2?: string): Promise<TourPlaceItem[]> {
  const key = `${cat1 ?? ''}:${cat2 ?? ''}`;
  const cached = categoryCache.get(key);
  if (cached) return cached;
  const { items } = await callTour('categoryCode2', { numOfRows: '50', pageNo: '1', cat1, cat2 }).catch(
    () => ({ totalCount: 0, items: [] as TourPlaceItem[] }),
  );
  categoryCache.set(key, items);
  return items;
}
async function resolveCategoryPath(cat1?: string, cat2?: string, cat3?: string): Promise<{ name: string | null; path: string | null }> {
  if (!cat1) return { name: null, path: null };
  const [cat1List, cat2List, cat3List] = await Promise.all([
    categoryChildren(),
    cat2 ? categoryChildren(cat1) : Promise.resolve([]),
    cat2 && cat3 ? categoryChildren(cat1, cat2) : Promise.resolve([]),
  ]);
  const findName = (list: TourPlaceItem[], code?: string) => list.find((i) => String(i.code) === code)?.name as string | undefined;
  const cat1Name = findName(cat1List, cat1);
  const cat2Name = cat2 ? findName(cat2List, cat2) : undefined;
  const cat3Name = cat3 ? findName(cat3List, cat3) : undefined;
  const path = [cat1Name, cat2Name, cat3Name].filter(Boolean).join(' > ') || null;
  return { name: cat1Name ?? null, path };
}

async function upsertTourPlaces(areaCode: string, rows: string): Promise<void> {
  for (const type of TOUR_BATCH_TYPES) {
    const { items } = await callTour('areaBasedList2', { numOfRows: rows, pageNo: '1', arrange: 'P', areaCode, contentTypeId: type }).catch(
      (e) => {
        console.warn(`  [type=${type}] 수집 실패(${(e as Error).message}) — 건너뜀`);
        return { totalCount: 0, items: [] as TourPlaceItem[] };
      },
    );
    for (const it of items) {
      if (!it.contentid) continue;
      const [regionId, categoryPath] = await Promise.all([
        resolveRegionId(areaCode, it.sigungucode),
        resolveCategoryPath(it.cat1, it.cat2, it.cat3),
      ]);
      const normalized = normalizeTourPlace(it, { regionId, categoryPath, sourceUpdatedAt: parseTourDate(it.modifiedtime) });
      const now = new Date();

      // AI-DATA-004 ① — 신원 조회는 항상 PlaceExternalLink 를 거친다(Place 자체의 unique 는 "최초
      // 생성 소스" 보존용 편의 필드일 뿐). 배치는 TourAPI 단일 소스만 다뤄서 크로스소스 스코어링
      // (place-master.service.ts findBestCrossSourceMatch)은 생략 — 이미 카카오 실시간 경로로 같은
      // 물리적 장소가 먼저 들어와 있었어도 배치가 그걸 모르고 새 place 를 만들 수 있음(알려진 한계,
      // 후속 과제: 배치도 PlaceMasterService.ensurePlace 를 거치게 하거나 배치 후 별도 정리 배치 추가).
      const link = await prisma.placeExternalLink.findUnique({
        where: { source_externalPlaceId: { source: PlaceSource.tour, externalPlaceId: normalized.externalPlaceId } },
      });

      if (link) {
        await prisma.place.update({
          where: { id: link.placeId },
          data: {
            title: normalized.title,
            addr1: normalized.addr1,
            jibunAddr: normalized.jibunAddr,
            phone: normalized.phone,
            lat: normalized.lat,
            lng: normalized.lng,
            regionId: normalized.regionId,
            image: normalized.image,
            status: PlaceStatus.ACTIVE,
            categoryCode: normalized.categoryCode as PlaceCategoryCode,
            subcategoryCode: normalized.subcategoryCode,
            optimizationRole: normalized.optimizationRole as PlaceOptimizationRole,
            sourceCategory: normalized.sourceCategory,
            sourceSubcategory: normalized.sourceSubcategory,
            sourceUpdatedAt: normalized.sourceUpdatedAt,
            contentHash: computeContentHash(normalized),
            lastSyncedAt: now,
            lastSeenAt: now,
          },
        });
      } else {
        const created = await prisma.place.create({
          data: {
            id: normalized.id,
            title: normalized.title,
            addr1: normalized.addr1,
            jibunAddr: normalized.jibunAddr,
            phone: normalized.phone,
            lat: normalized.lat,
            lng: normalized.lng,
            regionId: normalized.regionId,
            image: normalized.image,
            status: PlaceStatus.ACTIVE,
            categoryCode: normalized.categoryCode as PlaceCategoryCode,
            subcategoryCode: normalized.subcategoryCode,
            optimizationRole: normalized.optimizationRole as PlaceOptimizationRole,
            externalSource: PlaceSource.tour,
            externalPlaceId: normalized.externalPlaceId,
            sourceCategory: normalized.sourceCategory,
            sourceSubcategory: normalized.sourceSubcategory,
            sourceUpdatedAt: normalized.sourceUpdatedAt,
            contentHash: computeContentHash(normalized),
            lastSyncedAt: now,
            lastSeenAt: now,
          },
        });
        await prisma.placeExternalLink.create({
          data: { placeId: created.id, source: PlaceSource.tour, externalPlaceId: normalized.externalPlaceId, matchType: PlaceMatchType.PRIMARY },
        });
      }
    }
    console.log(`  [type=${type}] ${items.length}건 적재`);
  }
}

async function main() {
  const args = parseArgs();
  const areaCode = args.area ?? args.sido ?? '35';
  const rows = args.rows ?? '30';

  console.log(`=== TourAPI 배치 장소 수집 (area=${areaCode}, 유형=${TOUR_BATCH_TYPES.join(',')}) ===`);
  await upsertTourPlaces(areaCode, rows);

  const [total, byCategory] = await Promise.all([
    prisma.place.count({ where: { externalSource: PlaceSource.tour } }),
    prisma.place.groupBy({ by: ['categoryCode'], where: { externalSource: PlaceSource.tour }, _count: { _all: true } }),
  ]);
  console.log(`\n완료 — tour 배치 places 총 ${total}건`);
  byCategory.forEach((r) => console.log(`  ${r.categoryCode}: ${r._count._all}건`));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
