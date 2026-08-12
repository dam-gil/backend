import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { S3Service } from '../../integrations/s3/s3.service';

/**
 * 계정 + 데이터 삭제 (앱스토어 게이트 · 03_PRIVACY_SECURITY §7).
 * 삭제: 회원정보(비식별)·취향·위치기록·여행기록·공개콘텐츠·댓글/좋아요·찜·차단·미디어(S3)·
 * 코스생성 결과/이벤트·추천 행동로그.
 * 분리보관: 신고 기록(reporterId 유지 — 부정이용 방지/법령).
 * 문의: userId 만 de-link(지원 이력 유지).
 */
@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
  ) {}

  async deleteAccount(userId: bigint) {
    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: '사용자를 찾을 수 없음' });

    // 내 여행 id (여행에 달린 남의 좋아요/댓글도 함께 정리해야 함)
    const ownTrips = await this.prisma.trip.findMany({ where: { userId }, select: { id: true } });
    const ownTripIds = ownTrips.map((t) => t.id);
    // TR-DATA(P5) trip_item_decorations 는 tripItemId 스칼라 FK(cascade 없음) — 정리하려면 미리 id 확보 필요
    const ownTripItems = ownTripIds.length
      ? await this.prisma.tripItem.findMany({ where: { tripId: { in: ownTripIds } }, select: { id: true } })
      : [];
    const ownTripItemIds = ownTripItems.map((i) => i.id);

    const [courseCount, behaviorLogCount] = await Promise.all([
      this.prisma.course.count({ where: { userId } }),
      this.prisma.behaviorLog.count({ where: { userId } }),
    ]);

    // 내가 "남의 여행"에 남긴 좋아요/댓글 → 해당 여행 카운트 보정 필요(내 여행은 통째로 삭제되므로 제외)
    const [likeGroups, commentGroups] = await Promise.all([
      this.prisma.like.groupBy({
        by: ['tripId'],
        where: { userId, tripId: { notIn: ownTripIds } },
        _count: { _all: true },
      }),
      this.prisma.comment.groupBy({
        by: ['tripId'],
        where: { userId, deletedAt: null, tripId: { notIn: ownTripIds } },
        _count: { _all: true },
      }),
    ]);

    // S3 미디어 하드삭제 (트랜잭션 밖 — 외부 I/O). 실패해도 DB purge 는 진행.
    // TR-SRV-007 — 버킷 버저닝(정리 스크립트의 복구용) 켜져 있어도 탈퇴 유저 데이터는 노출 버전이
    // 아니라 전 버전+delete marker까지 영구 삭제해야 프라이버시 요구사항 충족(deletePrefix 는 버저닝
    // 환경에서 delete marker만 남겨 noncurrent 버전으로 복구 가능한 상태를 만들어버림).
    let s3Deleted = 0;
    try {
      s3Deleted = await this.s3.deletePrefixAllVersions(`media/${userId}/`);
    } catch (e) {
      this.logger.error(`S3 미디어 삭제 실패(계속 진행): ${(e as Error).message}`);
    }

    const ops: any[] = [];
    // 1) 남의 여행 카운트 보정
    for (const g of likeGroups) {
      ops.push(this.prisma.trip.update({ where: { id: g.tripId }, data: { likeCount: { decrement: g._count._all } } }));
    }
    for (const g of commentGroups) {
      ops.push(this.prisma.trip.update({ where: { id: g.tripId }, data: { commentCount: { decrement: g._count._all } } }));
    }
    // 2) 내 여행에 달린 모든 좋아요/댓글/아이템 삭제 (작성자 무관)
    if (ownTripIds.length) {
      ops.push(this.prisma.like.deleteMany({ where: { tripId: { in: ownTripIds } } }));
      ops.push(this.prisma.comment.deleteMany({ where: { tripId: { in: ownTripIds } } }));
      // TR-DATA(P5) — trip_daily_courses/trip_item_decorations 전부 스칼라 FK(cascade 없음),
      // 여기서 명시 삭제 안 하면 orphan 남음(과거 Course/CourseEvent 누락과 동일 유형, 갭#14 재발 방지)
      ops.push(this.prisma.tripDailyCourse.deleteMany({ where: { tripId: { in: ownTripIds } } }));
      // MP 흡수(P1) — diary_editor_states도 tripId 스칼라 FK(cascade 없음), 위와 동일 이유로 명시 삭제 필요
      ops.push(this.prisma.diaryEditorState.deleteMany({ where: { tripId: { in: ownTripIds } } }));
      if (ownTripItemIds.length) {
        ops.push(this.prisma.tripItemDecoration.deleteMany({ where: { tripItemId: { in: ownTripItemIds } } }));
      }
      ops.push(this.prisma.tripItem.deleteMany({ where: { tripId: { in: ownTripIds } } }));
    }
    // 3) 내 활동/데이터 삭제
    ops.push(this.prisma.like.deleteMany({ where: { userId } }));
    ops.push(this.prisma.comment.deleteMany({ where: { userId } }));
    ops.push(this.prisma.savedPlace.deleteMany({ where: { userId } }));
    ops.push(this.prisma.trip.deleteMany({ where: { userId } }));
    ops.push(this.prisma.media.deleteMany({ where: { ownerId: userId } }));
    ops.push(this.prisma.userProfile.deleteMany({ where: { userId } }));
    ops.push(this.prisma.userAgreement.deleteMany({ where: { userId } }));
    ops.push(this.prisma.block.deleteMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } }));
    // B9(코스) · 추천 행동로그 — B7 이후 추가된 테이블이라 기존 purge 목록에서 누락돼 있었음(COM-SRV-005 검증 중 발견).
    ops.push(this.prisma.courseEvent.deleteMany({ where: { userId } }));
    ops.push(this.prisma.course.deleteMany({ where: { userId } }));
    ops.push(this.prisma.behaviorLog.deleteMany({ where: { userId } }));
    // TR-BE-014 흡수(P6) — idempotency_keys도 userId 스칼라 FK(cascade 없음), per-user 데이터라 purge 대상
    ops.push(this.prisma.idempotencyKey.deleteMany({ where: { userId } }));
    // MP 흡수(P6) — feedbacks도 userId 스칼라 FK(cascade 없음), per-user 데이터라 purge 대상
    ops.push(this.prisma.feedback.deleteMany({ where: { userId } }));
    // 4) 문의는 지원 이력 유지 위해 de-link, 신고는 분리보관(그대로)
    ops.push(this.prisma.inquiry.updateMany({ where: { userId }, data: { userId: null } }));
    // 5) 회원정보 비식별화(tombstone) — 재로그인 차단 + 이메일 재사용 가능
    ops.push(
      this.prisma.user.update({
        where: { id: userId },
        data: {
          email: `deleted+${userId}@deleted.local`,
          nickname: '(탈퇴한 사용자)',
          passwordHash: null,
          status: 'deleted',
          deletedAt: new Date(),
        },
      }),
    );

    await this.prisma.$transaction(ops);

    return {
      deleted: true,
      purged: {
        trips: ownTripIds.length,
        courses: courseCount,
        behaviorLogs: behaviorLogCount,
        s3Objects: s3Deleted,
        othersTripsLikeAdjusted: likeGroups.length,
        othersTripsCommentAdjusted: commentGroups.length,
      },
      retained: { reports: 'reporterId 분리보관' },
    };
  }
}
