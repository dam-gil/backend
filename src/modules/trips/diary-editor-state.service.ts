import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AutosaveEditorStateDto } from './dto/trip.dto';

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
   */
  async autosave(userId: bigint, tripId: bigint, dto: AutosaveEditorStateDto) {
    const trip = await this.ownedTrip(userId, tripId);
    if (trip.status === 'completed') {
      throw new ConflictException({ code: 'DIARY_COMPLETED', message: '완료된 다이어리는 편집 상태를 저장할 수 없습니다' });
    }
    const dayNumber = dto.dayNumber;

    const existing = await this.prisma.diaryEditorState.findUnique({
      where: { tripId_dayNumber: { tripId, dayNumber } },
    });

    if (!existing) {
      if (dto.revision !== 0) {
        throw new ConflictException({ code: 'EDITOR_STATE_CONFLICT', message: '아직 저장된 적 없는 상태(revision은 0이어야 함)', detail: { serverRevision: 0 } });
      }
      const created = await this.prisma.diaryEditorState.create({
        data: { tripId, dayNumber, editorState: dto.editorState as object, revision: 1 },
      });
      return { dayNumber: created.dayNumber, revision: created.revision, updatedAt: created.updatedAt };
    }

    if (dto.revision !== existing.revision) {
      throw new ConflictException({
        code: 'EDITOR_STATE_CONFLICT',
        message: '다른 세션에서 먼저 저장됨',
        detail: { serverRevision: existing.revision },
      });
    }

    const result = await this.prisma.diaryEditorState.updateMany({
      where: { id: existing.id, revision: existing.revision }, // 원자적 CAS — WHERE 절에 revision 포함
      data: { editorState: dto.editorState as object, revision: { increment: 1 } },
    });

    if (result.count === 0) {
      // 그 사이 다른 요청이 먼저 커밋됨 — 진짜 최신 revision 재조회해서 반환(MP-BE-017)
      const latest = await this.prisma.diaryEditorState.findUniqueOrThrow({ where: { id: existing.id } });
      throw new ConflictException({
        code: 'EDITOR_STATE_CONFLICT',
        message: '다른 세션에서 먼저 저장됨',
        detail: { serverRevision: latest.revision },
      });
    }

    const updated = await this.prisma.diaryEditorState.findUniqueOrThrow({ where: { id: existing.id } });
    return { dayNumber: updated.dayNumber, revision: updated.revision, updatedAt: updated.updatedAt };
  }
}
