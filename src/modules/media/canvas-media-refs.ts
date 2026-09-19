import { PrismaClient } from '@prisma/client';

/**
 * 꾸미기 캔버스(`diary_editor_states.editorState.objects[]`)가 참조하는 미디어 추적 — 단일 소스.
 *
 * ── 왜 필요했나 ────────────────────────────────────────────────────────────
 * `Media.orphanedAt` 은 "어디에도 안 붙게 된 시점" 이고, 유예기간이 지나면 정리 크론이 DB 행과 S3
 * 파일을 지운다. `addItem()`·`setCover()` 는 참조가 생기는 순간 `orphanedAt = null` 로 되돌려
 * 보호하는데(trips.service.ts), **캔버스만 그 규약 밖에 있었다** — 사용자가 다이어리 꾸미기에 올린
 * 사진이 `tripItem` 에도 표지에도 안 붙어 있어서 7일 뒤 조용히 삭제되고 깨진 이미지만 남았다
 * (2026-09-19 운영 실측: 살아있는 다이어리 1건의 사진 4장이 9/26 삭제 예정이었다).
 *
 * ── 왜 "전건 로드 후 JS 스캔" 인가 ────────────────────────────────────────
 * `media.tripId` 로 그 트립의 캔버스만 조회하는 최적화는 **틀린다** — 캔버스가 참조하는 미디어 55개
 * 중 34개가 `media.tripId = null` 이었다(운영 실측). 미디어에서 캔버스로 거꾸로 찾아갈 길이 없다.
 * `diary_editor_states` 는 24행 / 120 kB / objects 합계 78개 규모라(운영 실측) 전건을 읽어
 * `Set` 으로 만드는 비용이 무의미하게 작다. jsonb 경로 검색을 위해 `$queryRaw` 를 들이지 않는다
 * (스칼라 FK 정책 §3-2 — 배치 조회로 풀 수 있으면 raw SQL 을 쓰지 않는다).
 *
 * ── 왜 소프트삭제 다이어리는 제외하나 ─────────────────────────────────────
 * 사용자가 지운 다이어리의 캔버스 사진은 **정리되는 게 맞다**. 삭제 복구 엔드포인트가 없어서
 * 보호해두면 영구히 안 지워지는 쓰레기가 된다. 그래서 `isDeleted = false` 인 다이어리만 센다.
 */

/** editorState JSON 에서 IMAGE 객체의 mediaId 만 뽑는다(순수 함수 — 검증 스크립트가 직접 쓴다). */
export function collectCanvasMediaIds(editorState: unknown): string[] {
  const objects = (editorState as { objects?: unknown })?.objects;
  if (!Array.isArray(objects)) return [];
  const ids: string[] = [];
  for (const o of objects) {
    const obj = o as { objectType?: unknown; mediaId?: unknown };
    if (obj?.objectType !== 'IMAGE') continue;
    const raw = obj.mediaId;
    // mediaId 는 클라이언트가 보내는 문자열(@IsString)이다 — 숫자만 통과시킨다.
    // 숫자가 아니면 조용히 무시한다: autosave 는 자주 불리고 유실 비용이 커서, 값 하나가
    // 이상하다고 그 일자 편집 전체를 실패시키지 않는다(같은 이유로 color 도 그렇게 처리한다).
    if (typeof raw === 'string' && /^\d+$/.test(raw)) ids.push(raw);
    else if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) ids.push(String(raw));
  }
  return ids;
}

/**
 * **삭제되지 않은** 다이어리의 캔버스가 참조하는 미디어 id 전체(문자열 집합).
 *
 * 문자열로 담는다 — BigInt 를 `Set` 에 넣으면 값이 같아도 인스턴스 비교가 어긋나는 함정을 피한다.
 */
export async function loadLiveCanvasMediaIds(prisma: PrismaClient): Promise<Set<string>> {
  // 작은 쪽(editorState)을 먼저 읽고 그 tripId 로 살아있는 트립을 확인한다 — 트립 전건을 읽지 않는다.
  const states = await prisma.diaryEditorState.findMany({ select: { tripId: true, editorState: true } });
  if (!states.length) return new Set();

  const tripIds = [...new Set(states.map((s) => s.tripId))];
  const liveTrips = await prisma.trip.findMany({
    where: { id: { in: tripIds }, isDeleted: false },
    select: { id: true },
  });
  const live = new Set(liveTrips.map((t) => t.id.toString()));

  const ids = new Set<string>();
  for (const s of states) {
    if (!live.has(s.tripId.toString())) continue; // 지워진 다이어리의 캔버스는 세지 않는다
    for (const id of collectCanvasMediaIds(s.editorState)) ids.add(id);
  }
  return ids;
}
