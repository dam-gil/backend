import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RegionSource } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PlacesService } from '../places/places.service';
import { PlaceMasterService } from '../places/place-master.service';
import { NormalizedPlace, normalizeTourPlace, normalizeKakaoPlace } from '../places/place-normalizer';
import { buildDegradedNotice } from '../../common/resilience/degraded-notice';
import { classifyPlace, deriveAxesFromCategory, isExcludedCandidate, seasonOf } from '../recommend/tag-rules';
import { CourseCandidate, laneOf, scoreCourseCandidate, targetMoodVector } from '../recommend/course-score';
import { ScoredCandidate, assembleCourse } from '../recommend/course-assembly';
import { computeCategoryDist, dataScore, findSimilarRegion, isColdStart } from '../recommend/region-similarity';
import { DEFAULT_ALGO_VERSION, Transport } from '../recommend/course.config';
import { CreateCourseDto, CreateCourseEventDto } from './dto/course.dto';

const CANDIDATE_TYPES = ['12', '14', '28']; // 관광지·문화·레포츠 (TourAPI 음식점·카페·숙박은 여전히 범위 밖 — 결정 S-3/S-1)
const KEYWORD_PLACE_TYPES = new Set(['12', '14', '28', '38']); // liked/mustInclude/start 키워드 매칭 허용 유형(TourAPI)
const KEYWORD_SEARCH_ROWS = '10'; // mustInclude 등 매칭 후보 폭(QA 버그1 — 첫 결과만 보면 유형이 안 맞는 지점이 걸릴 수 있어 스코어링할 여지를 둠)
// 유형 적합도 가점 — 관광지/문화시설 우선, 쇼핑(38)은 매장·지점명이 원 지명을 그대로 삼키는 경우가 많아 낮게(QA 버그1)
const KEYWORD_TYPE_FIT: Record<string, number> = { '12': 20, '14': 15, '28': 10, '38': -10 };
// AI-SRV-004 — 유형별 후보 수집 개수를 DTO/클라이언트가 전혀 못 건드리는 고정 상수로 둬서 후보풀
// 크기를 로직 레벨에서 bound(메모리·쿼터 방어). days/mustInclude/liked 상한(course.dto.ts)과 합쳐
// routeOrder()/2-opt 에 들어가는 최종 집합도 항상 작게 유지됨(course.config.ts TWO_OPT_TIME_BUDGET_MS 주석 참고).
const CANDIDATE_ROWS = '12'; // 유형별 후보 수집 개수
const REFERENCE_ROWS = '8'; // 콜드스타트 비교용 참고 지역은 가볍게만 수집
const REFERENCE_AREAS = [1, 6, 39]; // 서울·부산·제주 — 전국 사전계산 배치는 이번 범위 아님(쿼터 절약, try-course-full.ts 와 동일)

// ── 카카오 Local 카페·맛집 후보(결정 S-2/S-3) ────────────────────────────
// Kakao 카테고리 검색은 areaCode 가 아니라 좌표+반경 기반이라(최대 20km), TourAPI 의 지역 단위 수집과는
// 별도 경로로 앵커 좌표 주변만 보강한다 — province 전체를 커버하진 못하지만, "앵커 주변 후보 밀도 보강"
// (B9 잔여 항목①)과 정확히 같은 문제·같은 해법이라 이 김에 함께 해결.
const KAKAO_CATEGORY = { cafe: 'CE7', food: 'FD6' } as const;
const KAKAO_RADIUS_M = 20000; // 카카오 category 검색 최대 반경
const KAKAO_SIZE = 15; // 카카오 category 검색 페이지당 최대 개수 — 이것도 고정 상수(AI-SRV-004, 후보풀 상한)
// TourAPI 축 파생 규칙(tag-rules.ts TYPE_RULES/CAT2_RULES/CAT3_REFINE)을 재사용하기 위해 카카오 후보에도
// 같은 contenttypeid/cat2/cat3 코드를 부여한다 — 새 태깅 규칙표를 또 만들지 않기 위함(cat3 만 카페/음식 구분).
const KAKAO_AXES_HINT = {
  cafe: { contenttypeid: '39', cat2: 'A0502', cat3: 'A05020900' },
  food: { contenttypeid: '39', cat2: 'A0502', cat3: 'A05020100' },
} as const;

@Injectable()
export class CoursesService {
  private readonly logger = new Logger(CoursesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly places: PlacesService,
    private readonly config: ConfigService,
    private readonly placeMaster: PlaceMasterService,
  ) {}

  private toCourseCandidate(item: Record<string, any>, overview?: string | null, laneOverride?: string): CourseCandidate {
    const axes = deriveAxesFromCategory(item);
    const tag = classifyPlace(item, overview);
    return { item, axes, category: tag.category, moods: tag.moods, lane: laneOverride ?? laneOf(axes) };
  }

  private toScoredCandidate(cand: CourseCandidate, result: ReturnType<typeof scoreCourseCandidate>, pinned = false): ScoredCandidate {
    return {
      contentId: cand.item.contentid,
      lat: Number(cand.item.mapy),
      lng: Number(cand.item.mapx),
      pinned,
      candidate: cand,
      result,
    };
  }

  /**
   * 키워드-상호명 일치도 + 유형 적합도 점수(QA 버그1) — TourAPI searchKeyword2 는 arrange=A(제목순)라
   * 관련도 순이 아니고, 상호명에 지명이 그대로 들어간 매장(예: "다비치안경 해운대해수욕장입구점")이
   * 실제 랜드마크보다 먼저 오는 경우가 있어 첫 매치를 그냥 쓰면 안 됨.
   */
  private scoreKeywordMatch(keyword: string, place: Record<string, any>): number {
    const title = String(place.title ?? '');
    // 정확일치만 별도 우대 — "접두일치" 단계를 따로 두면 "불국사" 검색 시 "불국사(서울)"(접두일치)가
    // "경주 불국사"(지명이 앞에 붙어 접두일치가 아닌 부분일치)를 이겨버리는 회귀가 있었음(QA 버그1
    // 검증 중 발견). 정확일치가 아니면 전부 동일 부분일치 취급 — 동점은 TourAPI 응답 순서(제목 가나다순)
    // 를 그대로 따르는데, 유명 랜드마크는 보통 "OO 첨성대"보다 앞선 지명이 붙어도 앞순서로 정렬되는 편.
    let score = title === keyword ? 100 : 30;

    score += KEYWORD_TYPE_FIT[String(place.contenttypeid)] ?? 0;
    // "OO 지점/입구점/2호점" 같은 체인 매장 지점명 패턴 — 원 지명을 상호에 붙인 무관 유형 배제(QA 버그1)
    if (String(place.contenttypeid) === '38' && /(입구점|사거리점|역점|\d+호점|점)$/.test(title)) score -= 30;
    return score;
  }

  /**
   * 키워드로 실제 장소 하나 찾아서 CourseCandidate 로(liked/mustInclude/start 공용). 좌표 없으면 스킵.
   * AI-SRV-012: 이전엔 places.search() 실패가 안 캐치돼서 TourAPI 장애 시 mustInclude/liked/start
   * 있는 코스 생성이 통째로 크래시났음 — 캐치해서 "그 키워드는 못 찾음" 취급(degraded 로만 표시).
   */
  private async resolveKeyword(keyword: string, degraded?: Set<string>): Promise<CourseCandidate | null> {
    let found;
    try {
      found = await this.places.search(keyword, undefined, KEYWORD_SEARCH_ROWS);
    } catch (e) {
      this.logger.warn(`resolveKeyword("${keyword}") 검색 실패(degraded 처리): ${(e as Error).message}`);
      degraded?.add('tour');
      return null;
    }
    if (found.degraded) degraded?.add('tour'); // place_cache 폴백으로 얻은 결과(AI-SRV-012)
    const candidates = found.items.filter((p) => KEYWORD_PLACE_TYPES.has(String(p.contenttypeid)) && !isExcludedCandidate(p) && p.mapx && p.mapy);
    if (!candidates.length) return null;
    const place = candidates.reduce((best, cur) =>
      this.scoreKeywordMatch(keyword, cur) > this.scoreKeywordMatch(keyword, best) ? cur : best,
    );
    const detail = await this.places.detail(place.contentid, place.contenttypeid).catch(() => null);
    return this.toCourseCandidate(place, detail?.common?.overview);
  }

  private async collectAreaCandidates(areaCode: number, rows: string, degraded?: Set<string>): Promise<CourseCandidate[]> {
    const lists = await Promise.all(
      CANDIDATE_TYPES.map((t) =>
        this.places
          .areaBased(String(areaCode), t, rows)
          .then((r) => {
            if (r.degraded) degraded?.add('tour'); // place_cache 폴백으로 얻은 결과(AI-SRV-012)
            return r;
          })
          .catch(() => {
            degraded?.add('tour');
            return { totalCount: 0, items: [] };
          }),
      ),
    );
    const byId = new Map<string, Record<string, any>>();
    for (const list of lists) {
      for (const it of list.items) {
        if (it.contentid && !byId.has(it.contentid) && !isExcludedCandidate(it) && it.mapx && it.mapy) byId.set(it.contentid, it);
      }
    }
    return [...byId.values()].map((it) => this.toCourseCandidate(it));
  }

  /** 카카오 검색 중심좌표 — 앵커(시작점 > 첫 필수장소) 우선, 없으면 이미 모은 TourAPI 후보의 중심점. */
  private pickKakaoAnchor(
    startCandidate: CourseCandidate | null,
    mustIncludeCandidates: CourseCandidate[],
    areaCandidates: CourseCandidate[],
  ): { lat: number; lng: number } | null {
    const anchor = startCandidate ?? mustIncludeCandidates[0];
    if (anchor) {
      const lat = Number(anchor.item.mapy);
      const lng = Number(anchor.item.mapx);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
    }
    const coords = areaCandidates
      .map((c) => ({ lat: Number(c.item.mapy), lng: Number(c.item.mapx) }))
      .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    if (!coords.length) return null;
    return {
      lat: coords.reduce((s, p) => s + p.lat, 0) / coords.length,
      lng: coords.reduce((s, p) => s + p.lng, 0) / coords.length,
    };
  }

  /**
   * 카카오 Local 카페(CE7)·음식점(FD6) 후보 수집 → cafe/food lane 으로 채움(결정 S-2/S-3/S-5).
   * AI-SRV-012: 카카오는 place_cache 로 대체 서빙하지 않음(정책) — 죽으면 그냥 "카페 없이" 완성되고
   * degraded 로만 표시.
   */
  private async collectKakaoCandidates(anchor: { lat: number; lng: number }, areaCode: number, degraded?: Set<string>): Promise<CourseCandidate[]> {
    const x = String(anchor.lng);
    const y = String(anchor.lat);
    const [cafeRes, foodRes] = await Promise.all([
      this.places.kakaoNearby(KAKAO_CATEGORY.cafe, x, y, KAKAO_RADIUS_M, KAKAO_SIZE).catch(() => {
        degraded?.add('kakao');
        return { totalCount: 0, items: [] };
      }),
      this.places.kakaoNearby(KAKAO_CATEGORY.food, x, y, KAKAO_RADIUS_M, KAKAO_SIZE).catch(() => {
        degraded?.add('kakao');
        return { totalCount: 0, items: [] };
      }),
    ]);

    const lanes: { lane: 'cafe' | 'food'; items: typeof cafeRes.items }[] = [
      { lane: 'cafe', items: cafeRes.items },
      { lane: 'food', items: foodRes.items },
    ];

    const out: CourseCandidate[] = [];
    const seen = new Set<string>();
    for (const { lane, items } of lanes) {
      for (const p of items) {
        const contentid = `kakao_${p.id}`;
        if (seen.has(contentid)) continue;
        const item = {
          contentid,
          title: p.place_name,
          addr1: p.road_address_name || p.address_name || '',
          mapx: p.x,
          mapy: p.y,
          areacode: areaCode,
          source: 'kakao' as const,
          kakaoCategoryName: p.category_name, // QA 버그3-② dedup 용(course-assembly.ts) — 상호명 유사도보다 정확한 신호
          ...KAKAO_AXES_HINT[lane],
        };
        // 방어적 체크(결정 S-1: 숙소는 소스 불문 영구 제외) — CE7/FD6 만 수집하므로 실제로 걸리는 일은 없음.
        if (isExcludedCandidate(item, 'kakao') || !item.mapx || !item.mapy) continue;
        seen.add(contentid);
        out.push(this.toCourseCandidate(item, p.category_name, lane));
      }
    }
    return out;
  }

  /**
   * AI-DATA-001 canonical Region 조회(운영에선 비어있을 수 있음 — 크래시 금지, 못 찾으면 null만 반환).
   * 시·군·구 매핑이 있으면 그걸로, 없으면 시·도 단위로 폴백(scripts/preprocess-regions.ts 와 동일 규칙).
   */
  private async resolveCanonicalRegionId(areaCode: number, sigunguCode?: string | number | null): Promise<string | null> {
    try {
      if (sigunguCode != null && sigunguCode !== '') {
        const sgg = await this.prisma.regionExternalMapping.findUnique({
          where: { source_externalCode: { source: RegionSource.tour, externalCode: `${areaCode}_${sigunguCode}` } },
        });
        if (sgg) return sgg.regionId;
      }
      const sido = await this.prisma.regionExternalMapping.findUnique({
        where: { source_externalCode: { source: RegionSource.tour, externalCode: String(areaCode) } },
      });
      return sido?.regionId ?? null;
    } catch (e) {
      this.logger.warn(`resolveCanonicalRegionId 실패(무시, regionId 없이 진행): ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * AI-DATA-003/004 실배선(2026-08-06) — 사용자가 실제 선택한 장소(mustInclude/liked/start)만
   * Place Master 에 연결한다(코스 pool·카카오 cafe/food lane 은 이번 범위 밖 — 07_NEXT_STEPS 참고).
   * mustInclude/liked/start 는 resolveKeyword() 가 TourAPI 검색으로만 채우므로 현재는 항상 tour: 소스
   * (카카오 분기는 향후 대비 방어적으로만 유지). **best-effort** — 여기서 무슨 일이 나도 절대 밖으로
   * 안 던짐(catch 후 로그만) 이므로 이 메서드의 성공/실패는 코스 생성 결과에 어떤 영향도 없다.
   */
  private async linkSelectedPlacesToMaster(candidates: CourseCandidate[], areaCode: number): Promise<void> {
    try {
      const normalized: NormalizedPlace[] = await Promise.all(
        candidates.map(async (c) => {
          const item = c.item;
          const contentId = String(item.contentid ?? '');
          if (contentId.startsWith('kakao_')) {
            const regionId = await this.resolveCanonicalRegionId(areaCode);
            return normalizeKakaoPlace(item, { regionId, lane: c.lane === 'cafe' ? 'cafe' : 'food' });
          }
          const regionId = await this.resolveCanonicalRegionId(areaCode, item.sigungucode);
          return normalizeTourPlace(item, { regionId });
        }),
      );
      await this.placeMaster.ensurePlaces(normalized);
    } catch (e) {
      this.logger.warn(`Place Master 연결 실패(무시, 코스 생성은 계속): ${(e as Error).message}`);
    }
  }

  /** Stage0 콜드스타트 판정 + (콜드스타트면) 유사 지역 안내문구. 목표 지역 자체는 절대 대체하지 않음. */
  private async coldStartNotice(areaCode: number, candidates: CourseCandidate[]): Promise<string | undefined> {
    const [tripCount, courseCount] = await Promise.all([
      this.prisma.trip.count({ where: { areaCode } }),
      this.prisma.course.count({ where: { targetArea: areaCode } }),
    ]);
    if (!isColdStart(tripCount, courseCount)) return undefined;
    this.logger.debug(`콜드스타트: area=${areaCode} tripCount=${tripCount} courseCount=${courseCount} dataScore=${dataScore(tripCount, courseCount)}`);

    const targetProfile = {
      areaCode,
      categoryDist: computeCategoryDist(candidates.map((c) => c.category)),
      scale: Math.min(1, candidates.length / 60),
    };
    const refProfiles = await Promise.all(
      REFERENCE_AREAS.filter((a) => a !== areaCode).map(async (ref) => {
        const refCands = await this.collectAreaCandidates(ref, REFERENCE_ROWS);
        return { areaCode: ref, categoryDist: computeCategoryDist(refCands.map((c) => c.category)), scale: Math.min(1, refCands.length / 60) };
      }),
    );
    const overrides = await this.prisma.regionSimilarityOverride.findMany({ where: { fromArea: areaCode } });
    const similar = findSimilarRegion(targetProfile, refProfiles, overrides);
    return similar
      ? `이 지역은 아직 여행 기록이 적어요. 성격이 비슷한 지역(areaCode=${similar.areaCode}, 유사도 ${similar.score.toFixed(2)}) 코스를 참고해보세요.`
      : '이 지역은 아직 여행 기록이 적어요.';
  }

  /** Stage 1~5 전체 파이프라인 → Course 저장 + CourseEvent(shown) 적재. LLM 미사용 — 후보는 TourAPI+카카오(카페·맛집)뿐, 이유는 매칭 축 규칙조립. */
  async generate(userId: bigint, dto: CreateCourseDto) {
    const transport: Transport = dto.transport ?? 'car';
    const days = dto.days ?? 1;
    const degraded = new Set<string>(); // AI-SRV-012 — 부분 실패 격리: 이번 요청에서 저하된 외부 소스 추적
    // AI-SRV-004 — .env 의 ALGO_VERSION 이 있으면 그걸, 없으면 기본값. 재배포 없이 값만 바꿔도 다음
    // 생성부터 반영됨(A/B·디버깅·재현용으로 Course 에 그대로 기록).
    const algoVersion = this.config.get<string>('ALGO_VERSION') ?? DEFAULT_ALGO_VERSION;

    const candidates = await this.collectAreaCandidates(dto.area, CANDIDATE_ROWS, degraded);
    // 콜드스타트 지역 프로필(Stage0)은 TourAPI 4유형 분포로 설계된 비교라 카카오 카페·맛집은 넣지 않는다(원 후보만).
    const coldStart = await this.coldStartNotice(dto.area, candidates);

    const [likedCandidates, mustIncludeCandidates, startCandidate] = await Promise.all([
      Promise.all((dto.liked ?? []).map((k) => this.resolveKeyword(k, degraded))).then((r) => r.filter((c): c is CourseCandidate => !!c)),
      Promise.all((dto.mustInclude ?? []).map((k) => this.resolveKeyword(k, degraded))).then((r) => r.filter((c): c is CourseCandidate => !!c)),
      dto.start ? this.resolveKeyword(dto.start, degraded) : Promise.resolve(null),
    ]);

    // AI-DATA-003/004 — 사용자가 선택한 장소만 Place Master 에 연결(best-effort, 반환값 미사용 —
    // 실패해도 아래 코스 조립에 어떤 영향도 없음).
    const selectedCandidates = [...likedCandidates, ...mustIncludeCandidates, ...(startCandidate ? [startCandidate] : [])];
    if (selectedCandidates.length) await this.linkSelectedPlacesToMaster(selectedCandidates, dto.area);

    const kakaoAnchor = this.pickKakaoAnchor(startCandidate, mustIncludeCandidates, candidates);
    const kakaoCandidates = kakaoAnchor
      ? await this.collectKakaoCandidates(kakaoAnchor, dto.area, degraded).catch(() => {
          degraded.add('kakao');
          return [];
        })
      : [];
    const allCandidates = [...candidates, ...kakaoCandidates];
    const notice = [coldStart, buildDegradedNotice(degraded)].filter(Boolean).join(' ') || undefined;

    const targetMood = targetMoodVector(dto.mood, likedCandidates.map((c) => c.moods));
    const season = seasonOf(new Date().getMonth() + 1);
    const scoreCtx = {
      themePrefs: dto.theme,
      categoryPrefs: dto.category,
      targetMood,
      targetAreaCode: dto.area,
      season,
      popCount: 0,
      maxPop: 0, // SavedPlace 인기 축 연동은 B9 잔여(현재는 중립) — course-score.ts 주석 참고
    };

    const pinnedIds = new Set(mustIncludeCandidates.map((c) => c.item.contentid));
    const startId = startCandidate?.item.contentid;
    const pool = allCandidates
      .filter((c) => !pinnedIds.has(c.item.contentid) && c.item.contentid !== startId)
      .map((c) => this.toScoredCandidate(c, scoreCourseCandidate(c, scoreCtx)));
    const pinned = mustIncludeCandidates.map((c) => this.toScoredCandidate(c, scoreCourseCandidate(c, scoreCtx), true));
    const startPlace = startCandidate ? this.toScoredCandidate(startCandidate, scoreCourseCandidate(startCandidate, scoreCtx), true) : undefined;

    const course = assembleCourse({ pinned, pool, startPlace, days, transport, notice, algoVersion });

    const saved = await this.prisma.course.create({
      data: {
        userId,
        targetArea: dto.area,
        transport,
        days: course.days,
        items: course.items as any,
        notice: course.notice,
        algoVersion: course.algoVersion,
      },
    });
    await this.prisma.courseEvent.create({ data: { courseId: saved.id, userId, type: 'shown', payload: { count: course.items.length } } });

    return {
      id: saved.id.toString(),
      targetArea: dto.area,
      transport,
      days: course.days,
      items: course.items,
      notice: course.notice,
      algoVersion: course.algoVersion,
    };
  }

  async list(userId: bigint) {
    const rows = await this.prisma.course.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, targetArea: true, transport: true, days: true, notice: true, algoVersion: true, createdAt: true },
    });
    return rows.map((r) => ({ ...r, id: r.id.toString() }));
  }

  private async ownedCourse(userId: bigint, courseId: bigint) {
    const course = await this.prisma.course.findFirst({ where: { id: courseId, userId } });
    if (!course) throw new NotFoundException({ code: 'NOT_FOUND', message: '코스를 찾을 수 없음' });
    return course;
  }

  async get(userId: bigint, courseId: bigint) {
    const c = await this.ownedCourse(userId, courseId);
    return { ...c, id: c.id.toString(), userId: c.userId.toString() };
  }

  async logEvent(userId: bigint, courseId: bigint, dto: CreateCourseEventDto) {
    await this.ownedCourse(userId, courseId);
    await this.prisma.courseEvent.create({ data: { courseId, userId, type: dto.type, payload: dto.payload as any } });
    return { logged: true };
  }
}
