import { Injectable, Logger } from '@nestjs/common';
import { PlaceCategoryCode, PlaceMatchType, PlaceMergeCandidateStatus, PlaceOptimizationRole, PlaceSource, PlaceStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { NormalizedPlace } from './place-normalizer';
import { AUTO_MATCH_THRESHOLD, CANDIDATE_RADIUS_KM, REVIEW_THRESHOLD, computeContentHash, scorePlaceMatch } from './place-dedup';
import { evaluatePlaceCoordinate } from './place-coordinate-quality';
// 위도 1도 ≈ 111km — 바운딩박스 사전필터 폭(정확한 반경 판정은 place-dedup.ts 의 haversine 이 함).
const DEG_PER_KM = 1 / 111;
// 밀집 지역(예: 번화가)에서 후보가 과도하게 많아 스코어링이 폭주하지 않도록 방어적 상한.
const MAX_MATCH_CANDIDATES = 50;

function sameCoordinate(
  left: number | null | undefined,
  right: number | null | undefined,
): boolean {
  if (left == null || right == null) {
    return left == null && right == null;
  }

  return left.toFixed(6) === right.toFixed(6);
}

/**
 * AI-DATA-003 ⑦ + AI-DATA-004 ①②③⑤⑥ — 사용자가 실제 선택하거나 AI 코스에 포함한 외부 장소를
 * 공통 Place Master와 연결한다. place-normalizer.ts 로 정규화한 값만 받는다(원본 아이템 직접 X —
 * 정규화 지점을 하나로 유지하기 위함).
 *
 * 신원 조회의 단일 진실 공급원은 PlaceExternalLink 다(Place.externalSource/externalPlaceId 는
 * "최초 생성 소스"를 보여주는 편의 필드일 뿐). 흐름:
 *   1) (source, externalPlaceId) 로 이미 연결된 place 가 있으면 → 최신 스냅샷으로 갱신만(①, 재수집 시 UPDATE)
 *   2) 처음 보는 조합이면 → 반경 내 기존 place 들과 크로스소스 매칭 스코어링(②)
 *      - 점수가 AUTO_MATCH_THRESHOLD 이상 → 기존 place 에 자동 연결 + 병합이력 기록(③⑥)
 *      - REVIEW_THRESHOLD 이상 AUTO_MATCH_THRESHOLD 미만 → 일단 새 place_id 를 만들되 needsReview=true 로
 *        분리하고 PlaceMergeCandidate 대기열에 등록(⑤) — place_id 는 즉시 필요하므로 판정을 기다리지 않음
 *      - 그보다 낮으면(또는 후보 자체가 없으면) → 완전히 새 장소로 생성
 */
@Injectable()
export class PlaceMasterService {
  private readonly logger = new Logger(PlaceMasterService.name);

  constructor(private readonly prisma: PrismaService) {}

  async ensurePlace(place: NormalizedPlace): Promise<{ id: string; created: boolean }> {
    const source = place.externalSource as PlaceSource;
    const link = await this.prisma.placeExternalLink.findUnique({
      where: { source_externalPlaceId: { source, externalPlaceId: place.externalPlaceId } },
    });

    if (link) {
      await this.updatePlaceSnapshot(link.placeId, place);
      return { id: link.placeId, created: false };
    }

    // Place row는 존재하지만 PlaceExternalLink가 유실된 경우 self-healing.
    // Place.externalSource/externalPlaceId는 최초 생성 source를 보존하므로
    // 동일 source + externalPlaceId인 경우 PRIMARY link를 복구한다.
    const existingPrimaryPlace = await this.prisma.place.findUnique({
      where: {
        externalSource_externalPlaceId: {
          externalSource: source,
          externalPlaceId: place.externalPlaceId,
        },
      },
    });

    if (existingPrimaryPlace) {
      await this.prisma.placeExternalLink.upsert({
        where: {
          source_externalPlaceId: {
            source,
            externalPlaceId: place.externalPlaceId,
          },
        },
        create: {
          placeId: existingPrimaryPlace.id,
          source,
          externalPlaceId: place.externalPlaceId,
          matchType: PlaceMatchType.PRIMARY,
        },
        update: {
          placeId: existingPrimaryPlace.id,
        },
      });

      await this.updatePlaceSnapshot(existingPrimaryPlace.id, place);

      this.logger.warn(
        `PlaceExternalLink 복구: ${source}:${place.externalPlaceId} -> ${existingPrimaryPlace.id}`,
      );

      return {
        id: existingPrimaryPlace.id,
        created: false,
      };
    }


    const match = await this.findBestCrossSourceMatch(place);

    if (match && match.score >= AUTO_MATCH_THRESHOLD) {
      await this.linkToExisting(match.placeId, place, PlaceMatchType.AUTO_MATCHED, match.score);
      return { id: match.placeId, created: false };
    }

    const needsReview = !!match && match.score >= REVIEW_THRESHOLD;
    const created = await this.createPlace(place, needsReview);
    if (needsReview && match) {
      await this.prisma.placeMergeCandidate.create({
        data: {
          placeId: match.placeId,
          candidateSource: source,
          candidateExternalPlaceId: place.externalPlaceId,
          candidateSnapshot: place as unknown as Prisma.InputJsonValue,
          matchScore: match.score,
        },
      });
      this.logger.log(`검토 대기 등록: ${created.id} ↔ ${match.placeId}(score=${match.score.toFixed(2)})`);
    }
    return { id: created.id, created: true };
  }

  /** 여러 건을 한 번에 — 하나 실패해도 나머지는 계속 진행(장소 마스터 연결 실패가 코스 생성 자체를 막으면 안 됨). */
  async ensurePlaces(places: NormalizedPlace[]): Promise<void> {
    const results = await Promise.allSettled(places.map((p) => this.ensurePlace(p)));
    results.forEach((r, i) => {
      if (r.status === 'rejected') {
        this.logger.warn(`Place Master 연결 실패(무시): ${places[i].id} — ${(r.reason as Error)?.message}`);
      }
    });
  }

  /** 반경 내 "다른 출처만 연결된" 기존 place와 비교해 최고점 후보 하나만 반환. */
private async findBestCrossSourceMatch(
  place: NormalizedPlace,
): Promise<{ placeId: string; score: number } | null> {
  if (place.lat == null || place.lng == null) return null;

  const source = place.externalSource as PlaceSource;
  const oppositeSource =
    source === PlaceSource.tour
      ? PlaceSource.kakao
      : PlaceSource.tour;

  const latDelta = CANDIDATE_RADIUS_KM * DEG_PER_KM;
  const lngDelta =
    latDelta /
    Math.max(
      0.2,
      Math.cos((place.lat * Math.PI) / 180),
    );

  const nearby = await this.prisma.place.findMany({
    where: {
      lat: {
        gte: place.lat - latDelta,
        lte: place.lat + latDelta,
      },
      lng: {
        gte: place.lng - lngDelta,
        lte: place.lng + lngDelta,
      },

      // Place.externalSource가 아니라 PlaceExternalLink가
      // 실제 source 연결의 기준이다.
      externalLinks: {
        // 반대 source 연결이 반드시 있어야 함
        some: {
          source: oppositeSource,
        },

        // 현재 입력과 같은 source가 이미 연결된 Place는 제외
        none: {
          source,
        },
      },
    },

    take: MAX_MATCH_CANDIDATES,
  });

  if (!nearby.length) return null;

  let best: { placeId: string; score: number } | null = null;

  for (const cand of nearby) {
    const result = scorePlaceMatch(
      {
        title: place.title,
        addr1: place.addr1,
        jibunAddr: place.jibunAddr,
        phone: place.phone,
        lat: place.lat,
        lng: place.lng,
      },
      {
        title: cand.title,
        addr1: cand.addr1,
        jibunAddr: cand.jibunAddr,
        phone: cand.phone,
        lat: cand.lat,
        lng: cand.lng,
      },
    );

    if (!best || result.score > best.score) {
      best = {
        placeId: cand.id,
        score: result.score,
      };
    }
  }

  return best;
}

  private async createPlace(place: NormalizedPlace, needsReview: boolean) {
    const coordinateQuality = evaluatePlaceCoordinate(
    place.lat,
    place.lng,
    );
    const now = new Date();
    const created = await this.prisma.place.create({
      data: {
        id: place.id,
        title: place.title,
        addr1: place.addr1,
        jibunAddr: place.jibunAddr,
        phone: place.phone,
        lat: place.lat,
        lng: place.lng,
        regionId: place.regionId,
        image: place.image,
        status: PlaceStatus.ACTIVE,
        categoryCode: place.categoryCode as PlaceCategoryCode,
        subcategoryCode: place.subcategoryCode,
        optimizationRole: place.optimizationRole as PlaceOptimizationRole,
        externalSource: place.externalSource as PlaceSource,
        externalPlaceId: place.externalPlaceId,
        sourceCategory: place.sourceCategory,
        sourceSubcategory: place.sourceSubcategory,
        sourceUpdatedAt: place.sourceUpdatedAt,
        contentHash: computeContentHash(place),
        needsReview,
        lastSeenAt: now,
        lastSyncedAt: now,
        coordinateStatus: coordinateQuality.status,
        isSearchable: coordinateQuality.isSearchable,
      },
    });
    await this.prisma.placeExternalLink.create({
      data: { placeId: created.id, source: place.externalSource as PlaceSource, externalPlaceId: place.externalPlaceId, matchType: PlaceMatchType.PRIMARY },
    });
    return created;
  }

  /** ③⑥ 기존 place 에 새 외부 ID를 추가 연결 + 병합이력 기록, 그 김에 최신 스냅샷 반영. */
  private async linkToExisting(placeId: string, place: NormalizedPlace, matchType: PlaceMatchType, score: number): Promise<void> {
    await this.prisma.placeExternalLink.create({
      data: { placeId, source: place.externalSource as PlaceSource, externalPlaceId: place.externalPlaceId, matchType, matchScore: score },
    });
    await this.prisma.placeMergeLog.create({
      data: {
        targetPlaceId: placeId,
        mergedSource: place.externalSource as PlaceSource,
        mergedExternalPlaceId: place.externalPlaceId,
        matchScore: score,
        matchType,
      },
    });
    await this.updatePlaceSnapshot(placeId, place);
  }

  /** ④ 내용 해시가 그대로면 조회 확인만 갱신(쓰기 최소화), 바뀐 경우에만 실제 컬럼을 갱신. */
  private async updatePlaceSnapshot(placeId: string, place: NormalizedPlace): Promise<void> {
    const coordinateQuality = evaluatePlaceCoordinate(
    place.lat,
    place.lng,
    );
    const now = new Date();
    const newHash = computeContentHash(place);
    const existing = await this.prisma.place.findUnique({
      where: { id: placeId },
      select: { contentHash: true, lat: true, lng: true },
    });

    if (existing?.contentHash === newHash) {
      await this.prisma.place.update({ where: { id: placeId }, data: { lastSeenAt: now, lastSyncedAt: now } });
      return;
    }

    const coordinatesChanged =
      !sameCoordinate(existing?.lat, place.lat) ||
      !sameCoordinate(existing?.lng, place.lng);

    await this.prisma.place.update({
      where: { id: placeId },
      data: {
        title: place.title,
        addr1: place.addr1,
        jibunAddr: place.jibunAddr,
        phone: place.phone,
        lat: place.lat,
        lng: place.lng,
        ...(coordinatesChanged
          ? {
              emdName: null,
              riName: null,
              legalRegionCode: null,
              regionEnrichedAt: null,
            }
          : {}),
        regionId: place.regionId ?? undefined, // null 이면 기존 값 유지(더 부실한 소스가 나중에 지역정보를 지우지 않게)
        image: place.image ?? undefined,
        status: PlaceStatus.ACTIVE,
        categoryCode: place.categoryCode as PlaceCategoryCode,
        subcategoryCode: place.subcategoryCode,
        optimizationRole: place.optimizationRole as PlaceOptimizationRole,
        sourceCategory: place.sourceCategory,
        sourceSubcategory: place.sourceSubcategory,
        sourceUpdatedAt: place.sourceUpdatedAt ?? undefined,
        contentHash: newHash,
        lastSeenAt: now,
        lastSyncedAt: now,
        coordinateStatus: coordinateQuality.status,
        isSearchable: coordinateQuality.isSearchable,
      },
    });
  }

  /**
   * ⑤⑥ 검토 대기 후보를 승인/반려. 승인 시 후보 소스의 PlaceExternalLink 를 기존 place 로 옮기고
   * 병합이력을 남긴다. 주의(알려진 한계): 후보 소스가 판정 대기 중에 이미 만들어뒀던 별도 Place 행
   * 자체는 지우지 않는다 — 그 사이 다른 곳(예: 코스)에서 이미 그 place_id 를 참조했을 수 있어
   * 참조 무결성을 지키려면 포인터 이전(참조하는 쪽을 전부 새 place_id 로 바꾸는 작업)이 별도로
   * 필요하다(후속 과제로 남김). 지금은 "앞으로의 조회"만 기존 place 로 합쳐진다.
   */
  async resolveMergeCandidate(candidateId: bigint, decision: Exclude<PlaceMergeCandidateStatus, 'NEEDS_REVIEW'>): Promise<void> {
    const candidate = await this.prisma.placeMergeCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    if (candidate.status !== 'NEEDS_REVIEW') return;

    if (decision === 'APPROVED') {
      const link = await this.prisma.placeExternalLink.findUnique({
        where: { source_externalPlaceId: { source: candidate.candidateSource, externalPlaceId: candidate.candidateExternalPlaceId } },
      });
      if (link && link.placeId !== candidate.placeId) {
        const previousPlaceId = link.placeId;
        await this.prisma.placeExternalLink.update({
          where: { id: link.id },
          data: { placeId: candidate.placeId, matchType: PlaceMatchType.MANUAL, matchScore: candidate.matchScore },
        });
        await this.prisma.placeMergeLog.create({
          data: {
            targetPlaceId: candidate.placeId,
            mergedSource: candidate.candidateSource,
            mergedExternalPlaceId: candidate.candidateExternalPlaceId,
            previousPlaceId,
            matchScore: candidate.matchScore,
            matchType: PlaceMatchType.MANUAL,
          },
        });
      }
    }
    await this.prisma.placeMergeCandidate.update({ where: { id: candidateId }, data: { status: decision, resolvedAt: new Date() } });
  }
}
