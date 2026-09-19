/**
 * TR-SRV-007 — 미완/orphan 미디어 정리(운영 cron 전용, verify 스크립트 아님 — production에서도 실행됨).
 * 정리 대상 3종(전부 유예기간 지난 것만, media.constants.ts 상수 참고):
 *  ① status pending/encoding — 업로드 후 complete() 안 하고 방치(PENDING_GRACE_HOURS)
 *  ② status ready/failed + orphanedAt(어디에도 안 붙게 된 시점) 지남(ORPHAN_GRACE_DAYS)
 *  ③ 소프트삭제된 다이어리(Trip.isDeleted) 소속 미디어, deletedAt 지남(TRIP_DELETED_GRACE_DAYS)
 * 안전 원칙: 지금 실제로 참조 중인 미디어(활성 TripItem·현재 표지·**살아있는 다이어리의 꾸미기
 * 캔버스**·미삭제 트립)는 삭제 직전에 한 번 더 재확인 후에도 절대 안 지운다 — 애매하면 skip.
 * best-effort(실패해도 다음 건 계속, 크래시 금지).
 *
 * ⚠️ 2026-09-20 — 재확인이 `tripItemId` 와 `coverMediaId` **둘만** 보고 있어서, 꾸미기 캔버스
 * (`diary_editor_states.editorState.objects[].mediaId`)에만 놓인 사진이 7일 뒤 삭제되고 있었다
 * (운영 실측: 살아있는 다이어리 1건의 4장이 삭제 예정이었다). 캔버스 참조와 렌더 표지
 * (`renderedCoverMediaId`)를 재확인에 추가했다 — 이 가드가 곧 "어디서든 참조되면 안 지운다" 다.
 *
 * 사용법: npm run media:cleanup (로컬 수동 실행 또는 scripts/deploy/install-media-cleanup-cron.sh 로 등록된 cron)
 */
import '../src/config/load-env';
process.env.DATABASE_URL = `${process.env.DATABASE_URL}&pgbouncer=true`;

import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { S3Service } from '../src/integrations/s3/s3.service';
import { ORPHAN_GRACE_DAYS, PENDING_GRACE_HOURS, TRIP_DELETED_GRACE_DAYS } from '../src/modules/media/media.constants';
import { loadLiveCanvasMediaIds } from '../src/modules/media/canvas-media-refs';

// main.ts 부트스트랩을 안 거치므로 BigInt PK 직렬화 패치를 동일하게 적용(로그 출력용)
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

type Reason = 'stale-pending' | 'orphan' | 'soft-deleted-trip';

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);
  const s3 = app.get(S3Service);

  const now = Date.now();
  const pendingCutoff = new Date(now - PENDING_GRACE_HOURS * 3600_000);
  const orphanCutoff = new Date(now - ORPHAN_GRACE_DAYS * 86_400_000);
  const tripDeletedCutoff = new Date(now - TRIP_DELETED_GRACE_DAYS * 86_400_000);

  // ① 미완 업로드
  const stalePending = await prisma.media.findMany({
    where: { status: { in: ['pending', 'encoding'] }, orphanedAt: { not: null, lt: pendingCutoff } },
  });

  // ② orphan
  const staleOrphans = await prisma.media.findMany({
    where: { status: { in: ['ready', 'failed'] }, orphanedAt: { not: null, lt: orphanCutoff } },
  });

  // ③ 소프트삭제된 다이어리 소속(트립 자체는 안 건드림 — 미디어만)
  const deletedTrips = await prisma.trip.findMany({
    where: { isDeleted: true, deletedAt: { not: null, lt: tripDeletedCutoff } },
    select: { id: true, coverMediaId: true },
  });
  const deletedTripIds = deletedTrips.map((t) => t.id);
  const itemsOfDeletedTrips = deletedTripIds.length
    ? await prisma.tripItem.findMany({ where: { tripId: { in: deletedTripIds } }, select: { id: true } })
    : [];
  const itemIds = itemsOfDeletedTrips.map((i) => i.id);
  const coverIds = deletedTrips.map((t) => t.coverMediaId).filter((id): id is bigint => id != null);
  const mediaOfDeletedTrips =
    itemIds.length || coverIds.length
      ? await prisma.media.findMany({
          where: {
            OR: [...(itemIds.length ? [{ tripItemId: { in: itemIds } }] : []), ...(coverIds.length ? [{ id: { in: coverIds } }] : [])],
          },
        })
      : [];

  const candidates: Array<{ media: (typeof stalePending)[number]; reason: Reason }> = [
    ...stalePending.map((media) => ({ media, reason: 'stale-pending' as const })),
    ...staleOrphans.map((media) => ({ media, reason: 'orphan' as const })),
    ...mediaOfDeletedTrips.map((media) => ({ media, reason: 'soft-deleted-trip' as const })),
  ];

  // 꾸미기 캔버스가 참조하는 미디어 — 루프 밖에서 **한 번만** 읽는다(후보마다 다시 읽으면 N+1).
  // media 쪽에서 캔버스로 역추적할 키가 없어서(media.tripId 가 null 인 경우가 절반 이상이다)
  // 전건 스캔이 유일하게 옳은 방법이다 — 자세한 근거는 canvas-media-refs.ts 주석 참고.
  const canvasMediaIds = await loadLiveCanvasMediaIds(prisma);
  console.log(`[media-cleanup] 살아있는 캔버스가 참조하는 미디어 ${canvasMediaIds.size}건 — 삭제 후보에서 보호`);

  let cleaned = 0;
  let skipped = 0;
  let failed = 0;
  const seen = new Set<string>();

  for (const { media, reason } of candidates) {
    const key = media.id.toString();
    if (seen.has(key)) continue;
    seen.add(key);

    // 삭제 직전 최종 재확인(경합/최근 상태변경 대비 — 안전 최우선, 애매하면 skip)
    const fresh = await prisma.media.findUnique({ where: { id: media.id } });
    if (!fresh) continue; // 이미 없어짐(예: 계정삭제로 먼저 지워짐) — 정상, 카운트 안 함

    // ⓐ 살아있는 다이어리의 꾸미기 캔버스에 놓여 있으면 어떤 reason 이든 안 지운다.
    // reason 별 분기보다 **앞에** 둔다 — soft-deleted-trip 경로로 들어온 미디어라도 다른(살아있는)
    // 다이어리의 캔버스에 쓰이고 있을 수 있고, 그걸 지우면 멀쩡한 다이어리가 깨진다.
    if (canvasMediaIds.has(fresh.id.toString())) {
      skipped++;
      continue;
    }

    if (reason === 'soft-deleted-trip') {
      // 그 사이 다시 붙었거나(재확인 시점 기준) 소속 트립이 더 이상 삭제 상태가 아니면 skip
      if (fresh.tripItemId != null) {
        const item = await prisma.tripItem.findUnique({ where: { id: fresh.tripItemId }, select: { tripId: true } });
        const trip = item ? await prisma.trip.findUnique({ where: { id: item.tripId }, select: { isDeleted: true } }) : null;
        if (!trip?.isDeleted) {
          skipped++;
          continue;
        }
      } else {
        // 표지는 두 종류다 — 원본 표지(coverMediaId)와 렌더 표지(renderedCoverMediaId).
        // 렌더 표지를 빠뜨리면 표지 꾸미기 스냅샷이 사라진다.
        const stillCover = await prisma.trip.findFirst({
          where: { isDeleted: false, OR: [{ coverMediaId: fresh.id }, { renderedCoverMediaId: fresh.id }] },
        });
        if (stillCover) {
          skipped++;
          continue;
        }
      }
    } else {
      if (fresh.tripItemId != null) {
        skipped++;
        continue;
      }
      const stillCover = await prisma.trip.findFirst({
        where: { OR: [{ coverMediaId: fresh.id }, { renderedCoverMediaId: fresh.id }] },
      });
      if (stillCover) {
        skipped++;
        continue;
      }
      if (fresh.orphanedAt == null) {
        // 재확인 시점에 다시 후보에서 해제된 경우(addItem/setCover 로 방금 재연결됨)
        skipped++;
        continue;
      }
    }

    try {
      // media/{ownerId}/{mediaId}/ 프리픽스 통째 삭제 — 원본+파생본(thumb/list/detail 또는 play.mp4) 전부 포함.
      // 버킷 버저닝이 켜져 있으면 delete marker만 남아 lifecycle 만료 전까진 복구 가능(정리 실수 대비 — 계정삭제
      // purge 와 달리 여기선 의도적으로 진짜 영구삭제(deletePrefixAllVersions)를 쓰지 않음).
      await s3.deletePrefix(`media/${fresh.ownerId}/${fresh.id}/`);
      await prisma.media.delete({ where: { id: fresh.id } });
      cleaned++;
      console.log(`[media-cleanup] cleaned media ${fresh.id} (${reason})`);
    } catch (e) {
      failed++;
      console.error(`[media-cleanup] FAILED media ${fresh.id} (${reason}): ${(e as Error).message}`);
    }
  }

  console.log(`[media-cleanup] done — cleaned=${cleaned} skipped=${skipped} failed=${failed} candidates=${candidates.length}`);
  await app.close();
  if (failed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error('[media-cleanup] fatal:', e);
  process.exit(1);
});
