import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PlacesService } from '../places/places.service';
import { TourApiResult } from '../../integrations/tour-api/tour-api.service';
import { buildDegradedNotice } from '../../common/resilience/degraded-notice';
import {
  Axes,
  Season,
  TimeOfDay,
  WEIGHTS,
  accessMatch,
  budgetMatch,
  companionMatch,
  deriveAxesFromCategory,
  deriveAxesFromIntro,
  expandStyles,
  isExcludedCandidate,
  seasonMatch,
  seasonOf,
  themeMatch,
  timeMatch,
  timeOfDayOf,
} from './tag-rules';

const DEFAULT_AREA = '35'; // 경상북도(경주 포함) — 선호지역·찜 없을 때 폴백
const GROUP_B_TOPN = 5; // 상위 N 만 detailIntro 로 시간/비용/접근 보정(쿼터 절약)

interface Profile {
  travelStyles: string[];
  wishAreas: number[];
  companion?: string | null;
  transport?: string | null;
  budget?: string | null;
}

interface Scored {
  item: Record<string, any>;
  axes: Axes;
  score: number;
  parts: Record<string, number>;
  lane: string;
}

@Injectable()
export class RecommendService {
  private readonly logger = new Logger(RecommendService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly places: PlacesService,
  ) {}

  private async loadProfile(userId: bigint): Promise<Profile> {
    const p = await this.prisma.userProfile.findUnique({ where: { userId } });
    return {
      travelStyles: p?.travelStyles ?? [],
      wishAreas: p?.wishAreas ?? [],
      companion: p?.companion,
      transport: p?.transport,
      budget: p?.budget,
    };
  }

  private lane(axes: Axes): string {
    if (axes.type === '15') return 'festival';
    if (axes.type === '14') return 'culture';
    return 'sight';
  }

  /** 후보들에 대한 커뮤니티 찜 수(인기) 조회 → contentId별 count */
  private async popularity(contentIds: string[]): Promise<Map<string, number>> {
    if (!contentIds.length) return new Map();
    const rows = await this.prisma.savedPlace.groupBy({
      by: ['contentId'],
      where: { contentId: { in: contentIds } },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.contentId, r._count._all]));
  }

  /** Group A 점수(축 매칭). time/access/budget 은 중립(0.5) 자리값 → Group B 에서 보정. */
  private scoreGroupA(
    item: Record<string, any>,
    axes: Axes,
    profile: Profile,
    userThemes: Set<string>,
    season: Season,
    popCount: number,
    maxPop: number,
    repScore?: number, // blank 유저 폴백용 대표성 점수(TourAPI arrange=P 순서 기반) — 있으면 pop 대신 사용
  ): Scored {
    const inWish = profile.wishAreas.includes(Number(item.areacode));
    const parts = {
      theme: themeMatch(userThemes, axes.theme),
      region: inWish ? 1 : 0.5,
      companion: companionMatch(profile.companion, axes.companion),
      season: seasonMatch(season, axes.season),
      time: 0.5,
      access: 0.5,
      budget: 0.5,
      pop: repScore ?? (maxPop > 0 ? popCount / maxPop : 0),
    };
    return { item, axes, parts, score: this.weighted(parts), lane: this.lane(axes) };
  }

  private weighted(p: Record<string, number>): number {
    return (
      WEIGHTS.theme * p.theme +
      WEIGHTS.region * p.region +
      WEIGHTS.companion * p.companion +
      WEIGHTS.season * p.season +
      WEIGHTS.time * p.time +
      WEIGHTS.access * p.access +
      WEIGHTS.budget * p.budget +
      WEIGHTS.pop * p.pop
    );
  }

  /** 추천 이유 문구 — 매칭된 축에서 조립. themeMatch 는 미설정 시에도 중립 0.5를 주므로(감점 금지)
   *  hasThemeSignal(유저 취향이 실제로 있었는지)로 별도 가드 — 안 그러면 blank 유저에게도 "취향과 맞아요"가 붙는다. */
  private buildReason(s: Scored, profile: Profile, season: Season, hasThemeSignal: boolean, ctxTime?: TimeOfDay): string {
    const clauses: string[] = [];
    if (hasThemeSignal && s.parts.theme >= 0.5 && s.axes.theme.length) {
      clauses.push(`취향(${s.axes.theme.slice(0, 2).join('·')})과 잘 맞아요`);
    }
    if (s.parts.region >= 1) clauses.push('선호 지역에 있어요');
    if (s.parts.season >= 1) clauses.push(`${season}에 가기 좋아요`);
    if (ctxTime === '야간' && s.axes.timeOfDay === '야간') clauses.push('지금 시간대(야간)에 좋아요');
    if (s.parts.companion >= 1 && profile.companion) {
      const label = { solo: '혼자', friend: '친구', couple: '연인', family: '가족' }[profile.companion] ?? '';
      if (label) clauses.push(`${label} 여행에 어울려요`);
    }
    if (!clauses.length) clauses.push('이 지역 인기 장소예요');
    return clauses.slice(0, 3).join(', ');
  }

  /** 후보를 레인별로 라운드로빈 인터리브 → 관광지·문화·축제 균형 코스(음식점·카페는 후보에서 제외 — AI 추천 범위 밖) */
  private interleave(scored: Scored[], limit: number): Scored[] {
    const lanes: Record<string, Scored[]> = {};
    for (const s of scored) (lanes[s.lane] ??= []).push(s);
    for (const k of Object.keys(lanes)) lanes[k].sort((a, b) => b.score - a.score);

    const order = ['sight', 'culture', 'festival'];
    const out: Scored[] = [];
    let lastCat2 = '';
    let progressed = true;
    while (out.length < limit && progressed) {
      progressed = false;
      for (const lane of order) {
        const bucket = lanes[lane];
        if (!bucket?.length) continue;
        // 같은 cat2 연속 회피(가능하면 다음 것)
        let idx = bucket.findIndex((s) => String(s.item.cat2 ?? '') !== lastCat2);
        if (idx < 0) idx = 0;
        const pick = bucket.splice(idx, 1)[0];
        out.push(pick);
        lastCat2 = String(pick.item.cat2 ?? '');
        progressed = true;
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  private toCard(s: Scored, reason: string) {
    const it = s.item;
    return {
      contentId: it.contentid,
      contentTypeId: it.contenttypeid,
      title: it.title,
      addr1: it.addr1 ?? '',
      areaCode: it.areacode ? Number(it.areacode) : null,
      mapx: it.mapx ? Number(it.mapx) : null,
      mapy: it.mapy ? Number(it.mapy) : null,
      image: it.firstimage || it.firstimage2 || '',
      dist: it.dist ? Number(it.dist) : undefined,
      theme: s.axes.theme,
      lane: s.lane,
      score: Math.round(s.score * 1000) / 1000,
      reason,
    };
  }

  /** 후보 수집 → Group A 점수 → 상위 N Group B 보정 → 다양성 인터리브 → 이유 */
  async recommend(userId: bigint, opts: { limit?: number; area?: number; styles?: string }) {
    const limit = opts.limit ?? 8;
    const profile = await this.loadProfile(userId);
    const now = new Date();
    const season = seasonOf(now.getMonth() + 1);
    // 소프트 온보딩(결정 2): 요청 파라미터로 넘어온 스타일을 저장 프로필과 합쳐서 theme 신호로 사용
    const onboardingStyles = (opts.styles ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const userThemes = expandStyles([...profile.travelStyles, ...onboardingStyles]);
    // 완전 blank(결정 3): 취향·동행·선호지역 전부 미설정 → 모든 개인화 축이 중립이라 대표성/계절/축제로 폴백
    const isBlank = userThemes.size === 0 && !profile.companion && !profile.wishAreas.length;

    // 대상 지역: 쿼리 area > 선호지역 > 기본
    const targetAreas = opts.area != null ? [String(opts.area)] : profile.wishAreas.length ? profile.wishAreas.map(String) : [DEFAULT_AREA];
    const areasToUse = targetAreas.slice(0, 2); // 쿼터 방어

    // 후보 수집 (유형 혼합, 음식점·카페는 AI 추천 범위 밖이라 수집하지 않음)
    // blank 유저는 진행 중 축제(15)도 후보에 포함(결정 3 — "대표 관광지+진행 축제+계절 매칭" 폴백)
    // AI-SRV-012: degraded — 이번 요청에서 TourAPI 가 저하됐는지(캐치 또는 place_cache 폴백) 추적.
    const degraded = new Set<string>();
    const markTourResult = (r: TourApiResult) => {
      if (r.degraded) degraded.add('tour');
      return r;
    };
    const markTourFail = (): TourApiResult => {
      degraded.add('tour');
      return { totalCount: 0, items: [] };
    };
    const collected: Record<string, any>[] = [];
    for (const area of areasToUse) {
      const calls = [
        this.places.areaBased(area, '12', '20').then(markTourResult).catch(markTourFail),
        this.places.areaBased(area, '14', '8').then(markTourResult).catch(markTourFail),
      ];
      const [spots, culture] = await Promise.all(calls);
      collected.push(...spots.items, ...culture.items);
      if (isBlank) {
        const fest = await this.places.festivals(undefined, area, '6').catch(markTourFail);
        collected.push(...fest.items);
      }
    }

    // dedup (arrange=P/A 로 수집된 원 순서 보존 → blank 폴백 대표성 점수의 근거)
    const byId = new Map<string, Record<string, any>>();
    for (const it of collected) if (it.contentid && !byId.has(it.contentid)) byId.set(it.contentid, it);
    const items = [...byId.values()];
    if (!items.length) {
      return {
        context: { season, targetAreas: areasToUse.map(Number) },
        count: 0,
        items: [],
        note: buildDegradedNotice(degraded) ?? '후보를 찾지 못했습니다',
      };
    }

    // 인기(찜) — blank 유저는 신규 앱 특성상 거의 0이라 신뢰 못 함(결정 3) → TourAPI 원 순서 기반 대표성 점수로 대체
    const pop = await this.popularity([...byId.keys()]);
    const maxPop = Math.max(0, ...pop.values());

    // Group A 점수
    let scored = items.map((it, idx) => {
      const axes = deriveAxesFromCategory(it);
      const repScore = isBlank ? Math.max(0, 1 - idx / items.length) : undefined;
      return this.scoreGroupA(it, axes, profile, userThemes, season, pop.get(it.contentid) ?? 0, maxPop, repScore);
    });
    scored.sort((a, b) => b.score - a.score);

    // Group B 보정: 상위 N 만 intro 조회
    const top = scored.slice(0, GROUP_B_TOPN);
    await Promise.all(
      top.map(async (s) => {
        try {
          const intro = await this.places.intro(s.item.contentid, s.item.contenttypeid);
          s.axes = deriveAxesFromIntro(s.axes, intro);
          s.parts.time = timeMatch(timeOfDayOf(now.getHours()), s.axes.timeOfDay);
          s.parts.access = accessMatch(profile.transport, s.axes.access);
          s.parts.budget = budgetMatch(profile.budget, s.axes.cost);
          s.score = this.weighted(s.parts);
        } catch (e) {
          this.logger.debug(`Group B 보정 실패(무시): ${(e as Error).message}`);
        }
      }),
    );
    scored.sort((a, b) => b.score - a.score);

    // 다양성 인터리브 + 이유
    const picked = this.interleave(scored, limit);
    const cards = picked.map((s) => this.toCard(s, this.buildReason(s, profile, season, userThemes.size > 0, timeOfDayOf(now.getHours()))));

    const notice = buildDegradedNotice(degraded);
    return {
      context: { season, targetAreas: areasToUse.map(Number), profileUsed: userThemes.size > 0, blankFallback: isBlank },
      count: cards.length,
      items: cards,
      ...(notice ? { notice } : {}),
    };
  }

  /** "지금 갈 만한 곳" — 현재 위치 주변 + 계절·시간 강조 + 근처 축제. */
  async recommendNow(userId: bigint, lat: number, lng: number, opts: { radius?: number; limit?: number }) {
    const radius = opts.radius ?? 10000;
    const limit = opts.limit ?? 6;
    const profile = await this.loadProfile(userId);
    const now = new Date();
    const season = seasonOf(now.getMonth() + 1);
    const ctxTime = timeOfDayOf(now.getHours());
    const userThemes = expandStyles(profile.travelStyles);

    // AI-SRV-012: degraded — 이번 요청에서 TourAPI 가 저하됐는지(캐치 또는 place_cache 폴백) 추적.
    const degraded = new Set<string>();
    const near = await this.places.nearby(String(lat), String(lng), String(radius), undefined, '25').catch(() => {
      degraded.add('tour');
      return { totalCount: 0, items: [] } as TourApiResult;
    });
    if (near.degraded) degraded.add('tour');
    // nearby 는 유형 미필터라 여기서 제외(음식점·카페·숙박 — course-score.ts 의 단일 기준 재사용)
    const items = near.items.filter((it) => it.contentid && !isExcludedCandidate(it));
    if (!items.length) {
      return {
        context: { season, timeOfDay: ctxTime },
        count: 0,
        items: [],
        note: buildDegradedNotice(degraded) ?? '주변에서 후보를 찾지 못했습니다',
      };
    }

    const pop = await this.popularity(items.map((i) => i.contentid));
    const maxPop = Math.max(0, ...pop.values());

    // 근접도 + Group A + 시간 강조
    let scored = items.map((it) => {
      const axes = deriveAxesFromCategory(it);
      const s = this.scoreGroupA(it, axes, profile, userThemes, season, pop.get(it.contentid) ?? 0, maxPop);
      const dist = Number(it.dist ?? radius);
      const proximity = Math.max(0, 1 - dist / radius);
      s.parts.pop = Math.max(s.parts.pop, proximity); // 근접도를 인기 자리에 반영
      s.score = this.weighted(s.parts);
      return s;
    });
    scored.sort((a, b) => b.score - a.score);

    // 상위 N intro 보정(현재 시간대 매칭 강조)
    const top = scored.slice(0, GROUP_B_TOPN);
    await Promise.all(
      top.map(async (s) => {
        try {
          const intro = await this.places.intro(s.item.contentid, s.item.contenttypeid);
          s.axes = deriveAxesFromIntro(s.axes, intro);
          s.parts.time = timeMatch(ctxTime, s.axes.timeOfDay);
          s.parts.access = accessMatch(profile.transport, s.axes.access);
          s.parts.budget = budgetMatch(profile.budget, s.axes.cost);
          s.score = this.weighted(s.parts);
        } catch {
          /* 무시 */
        }
      }),
    );
    scored.sort((a, b) => b.score - a.score);

    const picked = this.interleave(scored, limit);
    const cards = picked.map((s) => this.toCard(s, this.buildReason(s, profile, season, userThemes.size > 0, ctxTime)));

    // 근처 축제 (오늘 기준)
    const areaCode = items[0]?.areacode ? String(items[0].areacode) : undefined;
    const fest = await this.places.festivals(undefined, areaCode, '5').catch(() => {
      degraded.add('tour');
      return { totalCount: 0, items: [] } as TourApiResult;
    });
    const festivals = fest.items.slice(0, 3).map((f) => ({
      contentId: f.contentid,
      title: f.title,
      addr1: f.addr1 ?? '',
      image: f.firstimage || f.firstimage2 || '',
      eventStartDate: f.eventstartdate,
      eventEndDate: f.eventenddate,
    }));

    const notice = buildDegradedNotice(degraded);
    return {
      context: { season, timeOfDay: ctxTime, radius },
      count: cards.length,
      items: cards,
      festivals,
      ...(notice ? { notice } : {}),
    };
  }

  /**
   * 행동 로그 적재 (추천 2단계용 — 지금은 수집만).
   * MAP-BE-014 흡수(P1): 지도 액션의 집계 축(categoryCode/regionId)을 선택적으로 함께 저장.
   * 여긴 사용자가 명시적으로 부르는 API 라 실패를 그대로 던진다(서버가 곁다리로 남기는 로그는
   * BehaviorLoggerService 쪽 — 그건 best-effort 로 삼킨다).
   */
  async logBehavior(
    userId: bigint,
    action: string,
    contentId?: string,
    weight = 1.0,
    axes?: { categoryCode?: string; regionId?: number },
  ) {
    await this.prisma.behaviorLog.create({
      data: { userId, action, contentId, weight, categoryCode: axes?.categoryCode ?? null, regionId: axes?.regionId ?? null },
    });
    return { logged: true };
  }
}
