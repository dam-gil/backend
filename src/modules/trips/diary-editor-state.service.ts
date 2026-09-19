import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AutosaveEditorStateDto } from './dto/trip.dto';
import { collectCanvasMediaIds } from '../media/canvas-media-refs';

/**
 * MP 흡수(P1) — 일자별 편집 캔버스(DiaryEditorState). TripItemDecoration(legacy, 기록 1개 단위)과
 * 공존하는 별도 canonical 모델 — 대체 아님(설계안 §4 판단).
 * 소유권 확인은 TripsService.ownedTrip()과 동일 패턴을 여기서도 그대로 씀(같은 트립 대상이라 재사용
 * 안 하고 중복 정의 — TripsService 는 private 메서드라 모듈 간 공유가 애매해서, 여기선 딱 이 파일
 * 안에서만 쓰는 로컬 버전으로 유지. 로직은 100% 동일: 없거나 남의 여행이거나 삭제됐으면 404).
 */
@Injectable()
export class DiaryEditorStateService {
  constructor(private readonly prisma: PrismaService) {}

  private async ownedTrip(userId: bigint, tripId: bigint) {
    const trip = await this.prisma.trip.findFirst({ where: { id: tripId, userId, isDeleted: false } });
    if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });
    return trip;
  }

  /** MP-BE-005 — 일자별 editor_state 전부 + 현재 편집 가능여부(editStatus, 저장 필드 아님 — Trip.status 매핑값). */
  async list(userId: bigint, tripId: bigint) {
    const trip = await this.ownedTrip(userId, tripId);
    const rows = await this.prisma.diaryEditorState.findMany({
      where: { tripId },
      orderBy: [{ dayNumber: 'asc' }],
    });
    return {
      editStatus: trip.status === 'completed' ? 'COMPLETED' : 'DRAFT', // §4 매핑
      days: rows.map((r) => ({
        dayNumber: r.dayNumber,
        editorState: r.editorState,
        revision: r.revision,
        updatedAt: r.updatedAt,
      })),
    };
  }

  /**
   * MP-BE-006/017 — 자동저장. revision 낙관적 동시성은 updateMany({where:{id,revision}}) 원자적
   * CAS로 방어(사전 비교는 빠른실패용, 실제 방어는 이 count===0 체크) — 두 요청이 동시에 같은
   * revision을 읽어도 DB 레벨에서 한쪽만 성공하고 나머지는 count=0으로 걸러져 409.
   * completed 다이어리는 트립 상태만 검사(§4) — completed→editing 재전환되면 자동으로 다시 저장 가능.
   * MP-BE-003 흡수(P2) — 같은 트랜잭션 안에서 Trip.updatedAt도 touch(최근수정순 반영). Trip 자체
   * 필드는 안 바뀌지만 @updatedAt은 update() 호출 자체로 갱신됨(data:{} 로도 충분).
   */
  async autosave(userId: bigint, tripId: bigint, dto: AutosaveEditorStateDto) {
    const trip = await this.ownedTrip(userId, tripId);
    if (trip.status === 'completed') {
      throw new ConflictException({ code: 'DIARY_COMPLETED', message: '완료된 다이어리는 편집 상태를 저장할 수 없습니다' });
    }
    const dayNumber = dto.dayNumber;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.diaryEditorState.findUnique({
        where: { tripId_dayNumber: { tripId, dayNumber } },
      });

      let result: { dayNumber: number; revision: number; updatedAt: Date };

      if (!existing) {
        if (dto.revision !== 0) {
          throw new ConflictException({ code: 'EDITOR_STATE_CONFLICT', message: '아직 저장된 적 없는 상태(revision은 0이어야 함)', detail: { serverRevision: 0 } });
        }
        result = await tx.diaryEditorState.create({
          data: { tripId, dayNumber, editorState: dto.editorState as object, revision: 1 },
        });
      } else {
        if (dto.revision !== existing.revision) {
          throw new ConflictException({
            code: 'EDITOR_STATE_CONFLICT',
            message: '다른 세션에서 먼저 저장됨',
            detail: { serverRevision: existing.revision },
          });
        }

        const casResult = await tx.diaryEditorState.updateMany({
          where: { id: existing.id, revision: existing.revision }, // 원자적 CAS — WHERE 절에 revision 포함
          data: { editorState: dto.editorState as object, revision: { increment: 1 } },
        });

        if (casResult.count === 0) {
          // 그 사이 다른 요청이 먼저 커밋됨 — 진짜 최신 revision 재조회해서 반환(MP-BE-017)
          const latest = await tx.diaryEditorState.findUniqueOrThrow({ where: { id: existing.id } });
          throw new ConflictException({
            code: 'EDITOR_STATE_CONFLICT',
            message: '다른 세션에서 먼저 저장됨',
            detail: { serverRevision: latest.revision },
          });
        }

        result = await tx.diaryEditorState.findUniqueOrThrow({ where: { id: existing.id } });
      }

      await tx.trip.update({ where: { id: tripId }, data: {} }); // MP-BE-003 — 최근수정순 touch

      // TR-SRV-007 — 캔버스에 놓인 사진은 **참조가 생긴 것**이므로 정리 후보에서 해제한다.
      // 이게 없어서 꾸미기용으로 올린 사진이 tripItem 에도 표지에도 안 붙은 채 7일 뒤 삭제되고
      // 깨진 이미지만 남았다(2026-09-19 운영 실측). addItem()·setCover() 는 원래 이 규약을
      // 지키고 있었고(orphanedAt: null), 캔버스만 빠져 있었다.
      //
      // ⚠️ `ownerId: userId` 필터가 필수다 — mediaId 는 클라이언트가 보내는 문자열이라, 남의
      // 미디어 id 를 실어 보내 **타인 미디어의 정리 상태를 조작**할 수 있다. 소유자 것만 건드린다.
      //
      // ⚠️ 캔버스에서 **빠진** 미디어를 다시 orphan 표시하지는 않는다. 같은 사진이 다른 일자
      // 캔버스에 남아 있을 수 있고(editorState 는 일자별 행이다), 여기서 잘못 표시하면 멀쩡한
      // 사진이 삭제 후보가 된다. 실제 삭제 판정은 정리 크론이 전 캔버스를 스캔해서 내린다
      // (canvas-media-refs.ts) — 표시를 지우는 쪽만 여기서, 위험한 방향은 저쪽에서.
      const canvasMediaIds = collectCanvasMediaIds(dto.editorState).map((id) => BigInt(id));
      if (canvasMediaIds.length) {
        await tx.media.updateMany({
          where: { id: { in: canvasMediaIds }, ownerId: userId },
          data: { orphanedAt: null },
        });
      }

      return { dayNumber: result.dayNumber, revision: result.revision, updatedAt: result.updatedAt };
    });
  }
}
