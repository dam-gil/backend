import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { buildRegionIndex, matchAddressRegion, RegionIndex } from '../regions/address-region';

/**
 * 다이어리 지역 태깅(`trip_regions`) 재계산 — TR-DATA-002 후속.
 *
 * ── 왜 "누적"이 아니라 "재계산"인가 ────────────────────────────────────────
 * 기록 장소를 **바꾸거나 빼면** 누적 방식에서는 예전 지역이 그대로 남는다(stale). 그래서 매번
 * **현재 확정된 모든 기록 장소에서 지역 집합을 다시 도출해 통째로 교체**한다. 그 결과 삭제 정책이
 * 따로 필요 없어진다 — "어떤 확정 기록도 그 지역을 가리키지 않으면 자동으로 빠진다" 가 곧 규칙이다.
 * add/change/remove 가 한 경로로 처리되고 멱등이다(같은 입력 → 같은 결과, 몇 번 돌려도 같다).
 *
 * ── 왜 sgg 와 부모 sido 를 **둘 다** 넣는가 ────────────────────────────────
 * `GET /search/diaries?regionId=` 는 `regions: { some: { regionId } }` **정확일치**다(계층 확장 없음).
 * sgg 만 넣으면 `?regionId=sido:1`(서울 전체) 검색에 안 걸린다. 검색 쿼리에 계층 확장을 넣는 대신
 * 태깅 시점에 부모까지 함께 남긴다 — 조인 테이블에 행 하나가 더 늘 뿐이고, 검색 경로는 그대로다.
 *
 * ── 주소 기반인 이유 ──────────────────────────────────────────────────────
 * place_cache 에는 TourRegion(숫자) `regionId` 도 있지만 그건 canonical(`sido:`/`sgg:`)이 아니다.
 * 주소(`addr1`)는 이미 우리 DB 에 있고(운영 실측 1,084/1,084 보유), #52 축제 백필이 쓰던 변환을
 * 그대로 재사용할 수 있다. 외부 API(좌표→행정구역) 호출이 없어 쿼터·장애에 묶이지 않는다.
 */
@Injectable()
export class TripRegionService {
  private readonly logger = new Logger(TripRegionService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** canonical Region 전체를 읽어 매칭 인덱스를 만든다(249행 규모라 매 호출 조회해도 가볍다). */
  private async loadIndex(): Promise<RegionIndex> {
    const rows = await this.prisma.region.findMany({ select: { id: true, level: true, name: true, parentId: true } });
    return buildRegionIndex(rows);
  }

  /**
   * 그 다이어리의 `trip_regions` 를 현재 기록 장소 기준으로 재계산한다.
   *
   * 확정 장소 = `confirmedPlaceContentId ?? placeContentId` (사용자 확정 우선, 없으면 자동매칭).
   * 제외된 기록(`isExcluded`)은 세지 않는다 — 공개 타임라인에서 빠지는 기록이 지역만 남기면 안 된다.
   *
   * 실패(주소 없음·시도 미상·동명 모호)는 **그 장소만 건너뛴다** — 추측해서 엉뚱한 지역을 남기는
   * 것보다 비어 있는 게 낫다(address-region.ts 의 원칙과 같다).
   *
   * @returns 교체 후 regionId 목록(정렬됨)과 매칭 실패 건수
   */
  async recompute(tripId: bigint): Promise<{ regionIds: string[]; unmatchedPlaces: number }> {
    const items = await this.prisma.tripItem.findMany({
      where: { tripId, isExcluded: false },
      select: { placeContentId: true, confirmedPlaceContentId: true },
    });

    const placeIds = [
      ...new Set(
        items
          .map((i) => i.confirmedPlaceContentId ?? i.placeContentId)
          .filter((v): v is string => v != null && v.length > 0),
      ),
    ];

    let desired: string[] = [];
    let unmatchedPlaces = 0;

    if (placeIds.length) {
      const places = await this.prisma.placeCache.findMany({
        where: { contentId: { in: placeIds } },
        select: { contentId: true, addr1: true },
      });

      // place_cache 에 없는 장소(아직 캐시에 안 들어온 id)도 미매칭으로 센다 — 조용히 0으로 보이면
      // "왜 지역이 안 붙지" 를 디버깅할 단서가 사라진다.
      unmatchedPlaces += placeIds.length - places.length;

      const index = await this.loadIndex();
      const sggIds = new Set<string>();
      for (const p of places) {
        const m = matchAddressRegion(p.addr1, index);
        if (!m.matched) {
          unmatchedPlaces++;
          continue;
        }
        sggIds.add(m.regionId);
      }

      if (sggIds.size) {
        // 부모 sido 까지 함께 — 상위 지역 검색(?regionId=sido:N)에도 걸리게 한다(클래스 주석 참고).
        const parents = await this.prisma.region.findMany({
          where: { id: { in: [...sggIds] } },
          select: { id: true, parentId: true },
        });
        const all = new Set<string>(sggIds);
        for (const r of parents) if (r.parentId) all.add(r.parentId);
        desired = [...all].sort();
      }
    }

    const current = (
      await this.prisma.tripRegion.findMany({ where: { tripId }, select: { regionId: true } })
    ).map((r) => r.regionId);

    const toAdd = desired.filter((id) => !current.includes(id));
    const toRemove = current.filter((id) => !desired.includes(id));

    // 변경 없으면 쓰기를 아예 안 한다 — autosave/publish 마다 불리는 경로라 무의미한 write 를 피한다.
    if (toAdd.length || toRemove.length) {
      await this.prisma.$transaction([
        ...(toRemove.length
          ? [this.prisma.tripRegion.deleteMany({ where: { tripId, regionId: { in: toRemove } } })]
          : []),
        ...(toAdd.length
          ? [
              this.prisma.tripRegion.createMany({
                data: toAdd.map((regionId) => ({ tripId, regionId })),
                skipDuplicates: true, // @@id([tripId, regionId]) — 경합에도 중복이 안 생긴다
              }),
            ]
          : []),
      ]);
      this.logger.debug(`trip ${tripId} 지역 재계산: +${toAdd.length} -${toRemove.length} → [${desired.join(',')}]`);
    }

    return { regionIds: desired, unmatchedPlaces };
  }
}
