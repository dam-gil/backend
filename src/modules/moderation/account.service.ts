import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AccountDeletionJob } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { S3Service } from '../../integrations/s3/s3.service';

// MP-BE-024 흡수(P4) — 삭제 대상(우리에 실제 존재하는 것만). 각 target은 독립적으로 재시도 가능하도록
// 스칼라 FK 정책(§3-2, DB 레벨 FK 제약 없음)이라 실행 순서가 정합성에 영향 없음(무엇을 먼저/나중에
// 지워도, 또는 일부만 지워진 채 남아도 orphan은 이미 소유 트립이 없어 어디서도 재도달 불가).
const DELETION_TARGETS = ['profile', 'diary', 'diary_editor', 'media', 'behavior_data', 'misc'] as const;
type DeletionTarget = (typeof DELETION_TARGETS)[number];
type TargetResult = { status: 'completed' | 'failed'; error?: string };
type TargetsJson = Record<DeletionTarget, TargetResult>;

const RETRY_ATTEMPTS = 3; // MP-BE-024 — transient 실패 자동 재시도(같은 target 안에서), 다 실패해야 FAILED
const RETRY_BACKOFF_MS = 200;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 계정 + 데이터 삭제 (앱스토어 게이트 · 03_PRIVACY_SECURITY §7, MP-BE-022/024 흡수 P4).
 * 확정 즉시(별도 트랜잭션) tombstone — 이후 어떤 target이 실패해도 계정은 절대 재활성화되지 않음.
 * 그다음 6개 target을 순서 무관하게 순차 실행, target마다 최대 RETRY_ATTEMPTS회 자동 재시도 후에도
 * 실패하면 그 target만 failed로 남기고 계속 진행(전체를 막지 않음) — AccountDeletionJob에 기록.
 * 삭제: 회원정보(비식별)·취향·위치기록·여행기록·공개콘텐츠·댓글/좋아요/찜/차단·미디어(S3)·
 * 코스생성 결과/이벤트·추천 행동로그·피드백. 분리보관: 신고 기록(reporterId 유지). 문의: userId de-link.
 */
@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
  ) {}

  // ── MP-BE-022 — 미리보기(실제 삭제 없음, 읽기 전용) ──
  async previewDeletion(userId: bigint) {
    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: '사용자를 찾을 수 없음' });

    const ownTrips = await this.prisma.trip.findMany({ where: { userId }, select: { id: true } });
    const ownTripIds = ownTrips.map((t) => t.id);

    const [tripItemCount, mediaCount, likeCount, commentCount, savedPlaceCount, savedDiaryCount, courseCount, behaviorLogCount, feedbackCount] = await Promise.all([
      ownTripIds.length ? this.prisma.tripItem.count({ where: { tripId: { in: ownTripIds } } }) : 0,
      this.prisma.media.count({ where: { ownerId: userId } }),
      this.prisma.like.count({ where: { userId } }),
      this.prisma.comment.count({ where: { userId, deletedAt: null } }),
      this.prisma.savedPlace.count({ where: { userId } }),
      this.prisma.savedDiary.count({ where: { userId } }),
      this.prisma.course.count({ where: { userId } }),
      this.prisma.behaviorLog.count({ where: { userId } }),
      this.prisma.feedback.count({ where: { userId } }),
    ]);

    return {
      deleted: false, // 실제 삭제는 확정(POST /account/deletion/confirm 또는 기존 DELETE /account) 시에만 진행
      willDelete: {
        trips: ownTripIds.length,
        tripItems: tripItemCount,
        media: mediaCount,
        likes: likeCount,
        comments: commentCount,
        savedPlaces: savedPlaceCount,
        savedDiaries: savedDiaryCount,
        courses: courseCount,
        behaviorLogs: behaviorLogCount,
        feedback: feedbackCount,
      },
      willAnonymize: ['email', 'nickname'],
      willRetain: { reports: 'reporterId 분리보관(부정이용 방지/법령)' },
    };
  }

  // ── MP-BE-022 — 확정(멱등: 이미 진행된 계정이면 새로 tombstone하지 않고 기존 job 그대로 반환) ──
  async confirmDeletion(userId: bigint) {
    const existingJob = await this.prisma.accountDeletionJob.findFirst({ where: { userId }, orderBy: { id: 'desc' } });
    if (existingJob) return this.formatJob(existingJob);

    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: '사용자를 찾을 수 없음' });

    const initialTargets = Object.fromEntries(DELETION_TARGETS.map((t) => [t, { status: 'processing' }])) as unknown as TargetsJson;

    // MP-BE-024 — tombstone + job 생성을 한 트랜잭션으로: "tombstone 됐는데 job 없음"/"job 있는데
    // tombstone 안 됨" 불일치를 안 만듦. tokenVersion 증가로 즉시 refresh 무효화(logout()과 동일 메커니즘,
    // refresh()는 이미 status/deletedAt도 별도 검사해서 tokenVersion 증가 없이도 막히지만 이중 방어).
    // MP-BE-021 흡수(P5) — RefreshToken row도 같은 트랜잭션에서 전부 revoke(tokenVersion 체크가 이미
    // 막지만, row 상태도 즉시 정확하게 맞춰둠 — 설계안 §3). 실제 삭제는 misc target에서.
    const [, , job] = await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          email: `deleted+${userId}@deleted.local`,
          nickname: '(탈퇴한 사용자)',
          passwordHash: null,
          status: 'deleted',
          deletedAt: new Date(),
          tokenVersion: { increment: 1 },
        },
      }),
      this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
      this.prisma.accountDeletionJob.create({ data: { userId, status: 'processing', targets: initialTargets } }),
    ]);

    return this.runTargets(userId, job, DELETION_TARGETS);
  }

  // ── MP-BE-024 — 재시도(이미 completed인 target은 건너뜀, failed였던 것만 재실행) ──
  async retryDeletion(userId: bigint) {
    const job = await this.prisma.accountDeletionJob.findFirst({ where: { userId }, orderBy: { id: 'desc' } });
    if (!job) throw new NotFoundException({ code: 'NOT_FOUND', message: '탈퇴 진행 이력이 없음' });
    if (job.status === 'completed') return this.formatJob(job);

    const targets = job.targets as unknown as TargetsJson;
    const pending = DELETION_TARGETS.filter((t) => targets[t]?.status !== 'completed');
    return this.runTargets(userId, job, pending, true);
  }

  // ── MP-BE-024 — 현재 진행상태 조회 ──
  async getDeletionStatus(userId: bigint) {
    const job = await this.prisma.accountDeletionJob.findFirst({ where: { userId }, orderBy: { id: 'desc' } });
    if (!job) throw new NotFoundException({ code: 'NOT_FOUND', message: '탈퇴 진행 이력이 없음' });
    return this.formatJob(job);
  }

  /** 기존 DELETE /account · DELETE /users/me 호환 — 내부적으로 confirmDeletion() 위임. */
  async deleteAccount(userId: bigint) {
    const job = await this.confirmDeletion(userId);
    return { deleted: true, job };
  }

  // ------------------------------------------------------------------
  // target 실행 — targetsToRun만 순서 무관하게 실행(순서가 삭제 정합성에 영향 없음, 클래스 상단 주석 참고).
  // ------------------------------------------------------------------
  private async runTargets(userId: bigint, job: AccountDeletionJob, targetsToRun: readonly DeletionTarget[], isRetry = false) {
    const ownTrips = await this.prisma.trip.findMany({ where: { userId }, select: { id: true } });
    const ownTripIds = ownTrips.map((t) => t.id);
    const ownTripItems = ownTripIds.length ? await this.prisma.tripItem.findMany({ where: { tripId: { in: ownTripIds } }, select: { id: true } }) : [];
    const ownTripItemIds = ownTripItems.map((i) => i.id);

    const handlers: Record<DeletionTarget, () => Promise<void>> = {
      profile: () => this.runProfileTarget(userId),
      diary: () => this.runDiaryTarget(userId, ownTripIds, ownTripItemIds),
      diary_editor: () => this.runDiaryEditorTarget(ownTripIds),
      media: () => this.runMediaTarget(userId),
      behavior_data: () => this.runBehaviorDataTarget(userId),
      misc: () => this.runMiscTarget(userId),
    };

    const existingTargets = (job.targets as unknown as TargetsJson) ?? {};
    const results: TargetsJson = { ...existingTargets } as TargetsJson;
    for (const name of targetsToRun) {
      results[name] = await this.runTargetWithRetry(name, handlers[name]);
    }

    const allCompleted = DELETION_TARGETS.every((t) => results[t]?.status === 'completed');
    const updated = await this.prisma.accountDeletionJob.update({
      where: { id: job.id },
      data: {
        status: allCompleted ? 'completed' : 'failed',
        targets: results,
        completedAt: allCompleted ? new Date() : null,
        ...(isRetry ? { retryCount: { increment: 1 } } : {}),
      },
    });
    return this.formatJob(updated);
  }

  private async runTargetWithRetry(name: DeletionTarget, fn: () => Promise<void>): Promise<TargetResult> {
    let lastError: string | undefined;
    for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
      try {
        await fn();
        return { status: 'completed' };
      } catch (e) {
        lastError = (e as Error).message;
        this.logger.warn(`탈퇴 target[${name}] 시도 ${attempt}/${RETRY_ATTEMPTS} 실패: ${lastError}`);
        if (attempt < RETRY_ATTEMPTS) await sleep(RETRY_BACKOFF_MS * attempt);
      }
    }
    return { status: 'failed', error: lastError };
  }

  private formatJob(job: AccountDeletionJob) {
    return {
      jobId: job.id.toString(),
      status: job.status,
      targets: job.targets,
      retryCount: job.retryCount,
      requestedAt: job.requestedAt,
      completedAt: job.completedAt,
    };
  }

  // ------------------------------------------------------------------
  // target 핸들러 — 기존 deleteAccount()의 ops[] 를 로직 변경 없이 그대로 6개 target으로 재배치.
  // ------------------------------------------------------------------

  private async runProfileTarget(userId: bigint) {
    await this.prisma.$transaction([
      this.prisma.userProfile.deleteMany({ where: { userId } }),
      this.prisma.userAgreement.deleteMany({ where: { userId } }),
    ]);
  }

  /** 여행·기록·꾸미기·소셜활동. 남의 트립에 남긴 좋아요/댓글은 삭제 전 카운트 보정부터. */
  private async runDiaryTarget(userId: bigint, ownTripIds: bigint[], ownTripItemIds: bigint[]) {
    const [likeGroups, commentGroups] = await Promise.all([
      this.prisma.like.groupBy({ by: ['tripId'], where: { userId, tripId: { notIn: ownTripIds } }, _count: { _all: true } }),
      this.prisma.comment.groupBy({ by: ['tripId'], where: { userId, deletedAt: null, tripId: { notIn: ownTripIds } }, _count: { _all: true } }),
    ]);

    const ops: any[] = [];
    for (const g of likeGroups) {
      ops.push(this.prisma.trip.update({ where: { id: g.tripId }, data: { likeCount: { decrement: g._count._all } } }));
    }
    for (const g of commentGroups) {
      ops.push(this.prisma.trip.update({ where: { id: g.tripId }, data: { commentCount: { decrement: g._count._all } } }));
    }
    if (ownTripIds.length) {
      ops.push(this.prisma.like.deleteMany({ where: { tripId: { in: ownTripIds } } }));
      // §2-1 — 내 다이어리가 하드삭제되므로 남이 그걸 저장해 둔 기록도 같이 지운다(orphan 방지).
      ops.push(this.prisma.savedDiary.deleteMany({ where: { tripId: { in: ownTripIds } } }));
      ops.push(this.prisma.comment.deleteMany({ where: { tripId: { in: ownTripIds } } }));
      ops.push(this.prisma.tripDailyCourse.deleteMany({ where: { tripId: { in: ownTripIds } } }));
      if (ownTripItemIds.length) {
        ops.push(this.prisma.tripItemDecoration.deleteMany({ where: { tripItemId: { in: ownTripItemIds } } }));
      }
      ops.push(this.prisma.tripItem.deleteMany({ where: { tripId: { in: ownTripIds } } }));
    }
    ops.push(this.prisma.like.deleteMany({ where: { userId } }));
    ops.push(this.prisma.comment.deleteMany({ where: { userId } }));
    ops.push(this.prisma.savedPlace.deleteMany({ where: { userId } }));
    ops.push(this.prisma.savedDiary.deleteMany({ where: { userId } })); // §2-1 — 내가 저장한 다이어리 기록
    ops.push(this.prisma.block.deleteMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } }));
    ops.push(this.prisma.trip.deleteMany({ where: { userId } }));
    await this.prisma.$transaction(ops);
  }

  private async runDiaryEditorTarget(ownTripIds: bigint[]) {
    if (!ownTripIds.length) return;
    await this.prisma.diaryEditorState.deleteMany({ where: { tripId: { in: ownTripIds } } });
  }

  /**
   * S3 전버전 purge(TR-SRV-007 — delete marker만 남기는 deletePrefix()와 달리 진짜 하드삭제) 실패해도
   * DB 미디어 행은 이 시도 안에서 그대로 지운다(원본 철학 유지) — 그래도 S3가 실패했으면 이 target
   * 자체는 throw 해서 재시도를 유도(다음 시도의 DB deleteMany는 이미 지워진 상태라 안전한 no-op).
   */
  private async runMediaTarget(userId: bigint) {
    let s3Error: string | undefined;
    try {
      await this.s3.deletePrefixAllVersions(`media/${userId}/`);
    } catch (e) {
      s3Error = (e as Error).message;
    }
    await this.prisma.media.deleteMany({ where: { ownerId: userId } });
    if (s3Error) throw new Error(`S3 미디어 삭제 실패: ${s3Error}`);
  }

  private async runBehaviorDataTarget(userId: bigint) {
    await this.prisma.$transaction([
      this.prisma.courseEvent.deleteMany({ where: { userId } }),
      this.prisma.course.deleteMany({ where: { userId } }),
      this.prisma.behaviorLog.deleteMany({ where: { userId } }),
    ]);
  }

  private async runMiscTarget(userId: bigint) {
    await this.prisma.$transaction([
      this.prisma.idempotencyKey.deleteMany({ where: { userId } }),
      this.prisma.feedback.deleteMany({ where: { userId } }),
      // MP-BE-021 흡수(P5) — refresh_tokens도 userId 스칼라 FK(cascade 없음), tombstone 트랜잭션에서
      // 이미 전부 revoke됐지만 실제 행 삭제는 여기서(§2-1 purge 대상)
      this.prisma.refreshToken.deleteMany({ where: { userId } }),
      this.prisma.inquiry.updateMany({ where: { userId }, data: { userId: null } }),
    ]);
  }
}
