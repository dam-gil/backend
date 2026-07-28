import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PlacesService } from '../places/places.service';
import { classifyPlace, deriveAxesFromCategory, isExcludedCandidate, seasonOf } from '../recommend/tag-rules';
import { CourseCandidate, laneOf, scoreCourseCandidate, targetMoodVector } from '../recommend/course-score';
import { ScoredCandidate, assembleCourse } from '../recommend/course-assembly';
import { computeCategoryDist, dataScore, findSimilarRegion, isColdStart } from '../recommend/region-similarity';
import { Transport } from '../recommend/course.config';
import { CreateCourseDto, CreateCourseEventDto } from './dto/course.dto';

const CANDIDATE_TYPES = ['12', '14', '28']; // 관광지·문화·레포츠 (음식점·카페·숙박은 AI 추천 범위 밖 — B8과 동일 정책)
const KEYWORD_PLACE_TYPES = new Set(['12', '14', '28', '38']); // liked/mustInclude/start 키워드 매칭 허용 유형
const CANDIDATE_ROWS = '12'; // 유형별 후보 수집 개수(쿼터 방어 — API 클라이언트가 조절 못 하게 고정)
const REFERENCE_ROWS = '8'; // 콜드스타트 비교용 참고 지역은 가볍게만 수집
const REFERENCE_AREAS = [1, 6, 39]; // 서울·부산·제주 — 전국 사전계산 배치는 이번 범위 아님(쿼터 절약, try-course-full.ts 와 동일)

@Injectable()
export class CoursesService {
  private readonly logger = new Logger(CoursesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly places: PlacesService,
  ) {}

  private toCourseCandidate(item: Record<string, any>, overview?: string | null): CourseCandidate {
    const axes = deriveAxesFromCategory(item);
    const tag = classifyPlace(item, overview);
    return { item, axes, category: tag.category, moods: tag.moods, lane: laneOf(axes) };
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

  /** 키워드로 실제 장소 하나 찾아서 CourseCandidate 로(liked/mustInclude/start 공용). 좌표 없으면 스킵. */
  private async resolveKeyword(keyword: string): Promise<CourseCandidate | null> {
    const found = await this.places.search(keyword, undefined, '5');
    const place = found.items.find((p) => KEYWORD_PLACE_TYPES.has(String(p.contenttypeid)) && !isExcludedCandidate(p) && p.mapx && p.mapy);
    if (!place) return null;
    const detail = await this.places.detail(place.contentid, place.contenttypeid).catch(() => null);
    return this.toCourseCandidate(place, detail?.common?.overview);
  }

  private async collectAreaCandidates(areaCode: number, rows: string): Promise<CourseCandidate[]> {
    const lists = await Promise.all(
      CANDIDATE_TYPES.map((t) => this.places.areaBased(String(areaCode), t, rows).catch(() => ({ totalCount: 0, items: [] }))),
    );
    const byId = new Map<string, Record<string, any>>();
    for (const list of lists) {
      for (const it of list.items) {
        if (it.contentid && !byId.has(it.contentid) && !isExcludedCandidate(it) && it.mapx && it.mapy) byId.set(it.contentid, it);
      }
    }
    return [...byId.values()].map((it) => this.toCourseCandidate(it));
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

  /** Stage 1~5 전체 파이프라인 → Course 저장 + CourseEvent(shown) 적재. LLM 미사용 — 후보 100% TourAPI, 이유는 매칭 축 규칙조립. */
  async generate(userId: bigint, dto: CreateCourseDto) {
    const transport: Transport = dto.transport ?? 'car';
    const days = dto.days ?? 1;

    const candidates = await this.collectAreaCandidates(dto.area, CANDIDATE_ROWS);
    const notice = await this.coldStartNotice(dto.area, candidates);

    const [likedCandidates, mustIncludeCandidates, startCandidate] = await Promise.all([
      Promise.all((dto.liked ?? []).map((k) => this.resolveKeyword(k))).then((r) => r.filter((c): c is CourseCandidate => !!c)),
      Promise.all((dto.mustInclude ?? []).map((k) => this.resolveKeyword(k))).then((r) => r.filter((c): c is CourseCandidate => !!c)),
      dto.start ? this.resolveKeyword(dto.start) : Promise.resolve(null),
    ]);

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
    const pool = candidates
      .filter((c) => !pinnedIds.has(c.item.contentid) && c.item.contentid !== startId)
      .map((c) => this.toScoredCandidate(c, scoreCourseCandidate(c, scoreCtx)));
    const pinned = mustIncludeCandidates.map((c) => this.toScoredCandidate(c, scoreCourseCandidate(c, scoreCtx), true));
    const startPlace = startCandidate ? this.toScoredCandidate(startCandidate, scoreCourseCandidate(startCandidate, scoreCtx), true) : undefined;

    const course = assembleCourse({ pinned, pool, startPlace, days, transport, notice });

    const saved = await this.prisma.course.create({
      data: { userId, targetArea: dto.area, transport, days: course.days, items: course.items as any, notice: course.notice },
    });
    await this.prisma.courseEvent.create({ data: { courseId: saved.id, userId, type: 'shown', payload: { count: course.items.length } } });

    return { id: saved.id.toString(), targetArea: dto.area, transport, days: course.days, items: course.items, notice: course.notice };
  }

  async list(userId: bigint) {
    const rows = await this.prisma.course.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, targetArea: true, transport: true, days: true, notice: true, createdAt: true },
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
