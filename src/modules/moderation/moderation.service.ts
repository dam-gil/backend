import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CreateInquiryDto,
  CreateReportDto,
  INQUIRY_TRANSITIONS,
  InquiryStatus,
  ListFeedbacksQueryDto,
  ListInquiriesQueryDto,
  ListReportsQueryDto,
  ModerationActionDto,
  REPORT_TRANSITIONS,
  ReplyInquiryDto,
  ReportStatus,
  ReportTargetType,
} from './dto/moderation.dto';
import { DEFAULT_PAGE, DEFAULT_PAGE_SIZE, paginateWithTotal, toSkip } from '../../common/pagination/paginate';
import { USER_STATUS } from '../users/users.constants';

@Injectable()
export class ModerationService {
  constructor(private readonly prisma: PrismaService) {}

  // ── 차단 ──────────────────────────────────────────────
  /** 사용자 차단 — 자기차단 금지, 대상 존재 확인, 멱등. B6 BlockFilterService 가 조회에서 소비. */
  async block(userId: bigint, targetId: bigint) {
    if (userId === targetId) {
      throw new BadRequestException({ code: 'VALIDATION', message: '자기 자신은 차단할 수 없음' });
    }
    const target = await this.prisma.user.findFirst({ where: { id: targetId, deletedAt: null } });
    if (!target) throw new NotFoundException({ code: 'NOT_FOUND', message: '대상 사용자를 찾을 수 없음' });

    await this.prisma.block.upsert({
      where: { blockerId_blockedId: { blockerId: userId, blockedId: targetId } },
      create: { blockerId: userId, blockedId: targetId },
      update: {},
    });
    return { blocked: true, targetId: targetId.toString() };
  }

  async unblock(userId: bigint, targetId: bigint) {
    await this.prisma.block.deleteMany({ where: { blockerId: userId, blockedId: targetId } });
    return { deleted: true };
  }

  /** 내가 차단한 사용자 목록 (닉네임 조인) */
  async listBlocks(userId: bigint) {
    const blocks = await this.prisma.block.findMany({
      where: { blockerId: userId },
      orderBy: { createdAt: 'desc' },
    });
    const ids = blocks.map((b) => b.blockedId);
    const users = ids.length
      ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, nickname: true } })
      : [];
    const nickById = new Map(users.map((u) => [u.id, u.nickname]));
    return blocks.map((b) => ({ blockedId: b.blockedId, nickname: nickById.get(b.blockedId) ?? null, createdAt: b.createdAt }));
  }

  // ── 신고 ──────────────────────────────────────────────
  /** 신고 대상이 실제 존재하는지 확인 (허수 신고 방지) */
  private async assertTargetExists(targetType: ReportTargetType, targetId: bigint) {
    const exists =
      targetType === 'trip'
        ? await this.prisma.trip.findUnique({ where: { id: targetId }, select: { id: true } })
        : targetType === 'comment'
          ? await this.prisma.comment.findUnique({ where: { id: targetId }, select: { id: true } })
          : await this.prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
    if (!exists) throw new NotFoundException({ code: 'NOT_FOUND', message: '신고 대상을 찾을 수 없음' });
  }

  /** 신고 접수 — 같은 대상에 대한 내 미처리(open/reviewing) 신고가 있으면 중복 생성 대신 반환. */
  async createReport(userId: bigint, dto: CreateReportDto) {
    const targetId = BigInt(dto.targetId);
    await this.assertTargetExists(dto.targetType, targetId);

    const dup = await this.prisma.report.findFirst({
      where: {
        reporterId: userId,
        targetType: dto.targetType,
        targetId,
        status: { in: ['open', 'reviewing'] },
      },
    });
    if (dup) return { ...dup, duplicated: true };

    const report = await this.prisma.report.create({
      data: {
        reporterId: userId,
        targetType: dto.targetType,
        targetId,
        reason: dto.reason,
        detail: dto.detail,
      },
    });
    return { ...report, duplicated: false };
  }

  /** 내 신고 내역 (처리 상태 확인 — §5-2 처리 결과 안내) */
  listMyReports(userId: bigint) {
    return this.prisma.report.findMany({ where: { reporterId: userId }, orderBy: { createdAt: 'desc' } });
  }

  /** 운영자 신고 처리 — 상태머신 전이 검증 (비허용 전이는 409). */
  async updateReportStatus(reportId: bigint, next: ReportStatus) {
    const report = await this.prisma.report.findUnique({ where: { id: reportId } });
    if (!report) throw new NotFoundException({ code: 'NOT_FOUND', message: '신고를 찾을 수 없음' });

    const current = report.status as ReportStatus;
    if (current === next) return report;
    const allowed = REPORT_TRANSITIONS[current] ?? [];
    if (!allowed.includes(next)) {
      throw new ConflictException({
        code: 'INVALID_TRANSITION',
        message: `'${current}' → '${next}' 전이는 허용되지 않음`,
      });
    }
    return this.prisma.report.update({ where: { id: reportId }, data: { status: next } });
  }

  // ── ④ 운영자 조치 (2026-09-17, 애플 재심사) ──────────────────
  /**
   * 운영자 신고함. 예전엔 `PATCH /reports/:id/status` 만 있어서 **접수된 신고를 볼 방법이 API 에 없었다**
   * — 상태를 바꿀 수는 있는데 무엇을 바꿔야 하는지 알 길이 없는 반쪽 상태였다.
   *
   * §3-2 스칼라 FK 정책이라 Prisma 조인이 없다. 그렇다고 $queryRaw 로 갈 필요는 없다 — targetType 이
   * 3종뿐이라 타입별로 id 를 모아 배치 조회하면 된다(listComments·relatedTrips 가 쓰는 기존 패턴).
   * 운영자가 "무엇을 숨길지" 판단하려면 대상의 발췌와 작성자가 필요해서 id 만 주지 않는다.
   *
   * total 을 항상 낸다 — 운영 화면이 "미처리 N건"을 쓰기 때문(무한스크롤 목록과 반대 정책).
   */
  async listReports(dto: ListReportsQueryDto) {
    const page = dto.page ?? DEFAULT_PAGE;
    const pageSize = dto.pageSize ?? DEFAULT_PAGE_SIZE;
    const where = {
      ...(dto.status ? { status: dto.status } : {}),
      ...(dto.targetType ? { targetType: dto.targetType } : {}),
    };

    const [total, reports] = await this.prisma.$transaction([
      this.prisma.report.count({ where }),
      this.prisma.report.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: toSkip(page, pageSize),
        take: pageSize,
      }),
    ]);

    const idsOf = (t: ReportTargetType) => reports.filter((r) => r.targetType === t).map((r) => r.targetId);
    const tripIds = idsOf('trip');
    const commentIds = idsOf('comment');
    const userTargetIds = idsOf('user');
    const reporterIds = reports.map((r) => r.reporterId).filter((v): v is bigint => v != null);

    const [trips, comments, targetUsers, reporters] = await Promise.all([
      tripIds.length
        ? this.prisma.trip.findMany({ where: { id: { in: tripIds } }, select: { id: true, userId: true, title: true, hiddenAt: true, isDeleted: true } })
        : Promise.resolve([]),
      commentIds.length
        ? this.prisma.comment.findMany({ where: { id: { in: commentIds } }, select: { id: true, userId: true, body: true, hiddenAt: true, deletedAt: true } })
        : Promise.resolve([]),
      userTargetIds.length
        ? this.prisma.user.findMany({ where: { id: { in: userTargetIds } }, select: { id: true, nickname: true, status: true } })
        : Promise.resolve([]),
      reporterIds.length
        ? this.prisma.user.findMany({ where: { id: { in: reporterIds } }, select: { id: true, nickname: true } })
        : Promise.resolve([]),
    ]);

    const tripById = new Map(trips.map((t) => [t.id.toString(), t]));
    const commentById = new Map(comments.map((c) => [c.id.toString(), c]));
    const userById = new Map(targetUsers.map((u) => [u.id.toString(), u]));
    const reporterById = new Map(reporters.map((u) => [u.id.toString(), u]));

    const items = reports.map((r) => {
      const key = r.targetId.toString();
      // 대상이 이미 지워졌을 수 있다(작성자 탈퇴·본인 삭제) — exists=false 로 알려서 운영자가
      // "이미 없어진 건"을 조치 없이 닫을 수 있게 한다.
      const target =
        r.targetType === 'trip'
          ? (() => {
              const t = tripById.get(key);
              return t
                ? { exists: true, authorId: t.userId.toString(), preview: t.title, hidden: t.hiddenAt != null, removed: t.isDeleted }
                : { exists: false };
            })()
          : r.targetType === 'comment'
            ? (() => {
                const c = commentById.get(key);
                return c
                  ? {
                      exists: true,
                      authorId: c.userId?.toString() ?? null,
                      preview: c.body.slice(0, 200), // 발췌 — 신고함에 본문 전체를 실을 이유가 없다
                      hidden: c.hiddenAt != null,
                      removed: c.deletedAt != null,
                    }
                  : { exists: false };
              })()
            : (() => {
                const u = userById.get(key);
                return u ? { exists: true, authorId: u.id.toString(), preview: u.nickname, suspended: u.status !== 'active' } : { exists: false };
              })();

      return {
        id: r.id.toString(),
        status: r.status,
        reason: r.reason,
        detail: r.detail,
        createdAt: r.createdAt,
        reporter: r.reporterId ? { id: r.reporterId.toString(), nickname: reporterById.get(r.reporterId.toString())?.nickname ?? null } : null,
        target: { type: r.targetType, id: key, ...target },
      };
    });

    return paginateWithTotal(items, page, pageSize, total);
  }

  /**
   * 조치와 함께 신고를 닫는다 — `reportId` 를 **명시했을 때만**. 자동 전이를 안 하는 이유는
   * ModerationActionDto 주석 참고(신고 N : 조치 1 이라 어느 신고를 닫을지 모호하다).
   * 이미 종료된 신고(resolved/rejected)면 조용히 넘어간다 — 조치 자체는 이미 성공했으므로
   * 여기서 409 를 던져 롤백시키면 "숨김은 됐는데 API 는 실패" 가 된다.
   */
  private async resolveReportIfRequested(reportId?: number) {
    if (reportId == null) return;
    const report = await this.prisma.report.findUnique({ where: { id: BigInt(reportId) } });
    if (!report) return;
    const current = report.status as ReportStatus;
    if (!(REPORT_TRANSITIONS[current] ?? []).includes('resolved')) return;
    await this.prisma.report.update({ where: { id: report.id }, data: { status: 'resolved' } });
  }

  /**
   * 다이어리 숨김 — 공개 노출 경로 전부에서 빠진다(PUBLIC_DIARY_FILTER + 우회 2곳).
   * 멱등: 이미 숨겨져 있으면 hiddenAt 을 덮어쓰지 않는다(최초 숨긴 시각을 보존).
   * 작성자 본인 목록에는 계속 보이고 hiddenAt 이 실려 나간다 — 콘텐츠를 뺏는 게 아니라 공개만 내린다.
   */
  async hideTrip(tripId: bigint, dto: ModerationActionDto) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { id: true, hiddenAt: true } });
    if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '다이어리를 찾을 수 없음' });

    if (trip.hiddenAt == null) {
      await this.prisma.trip.update({ where: { id: tripId }, data: { hiddenAt: new Date() } });
    }
    await this.resolveReportIfRequested(dto.reportId);
    const after = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { hiddenAt: true } });
    return { tripId: tripId.toString(), hidden: true, hiddenAt: after?.hiddenAt ?? null, reason: dto.reason ?? null };
  }

  /** 숨김 해제 — 오판을 되돌린다. hide 와 대칭(멱등). */
  async unhideTrip(tripId: bigint) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { id: true } });
    if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '다이어리를 찾을 수 없음' });
    await this.prisma.trip.update({ where: { id: tripId }, data: { hiddenAt: null } });
    return { tripId: tripId.toString(), hidden: false, hiddenAt: null };
  }

  /**
   * 댓글 숨김 — 목록에서 빠지는 동시에 `Trip.commentCount` 를 내린다.
   * 카운트를 안 내리면 "댓글 3개"인데 목록엔 2개만 나오는 불일치가 난다(map 의 diaryCount/목록
   * 불일치와 같은 유형의 사고). 이미 작성자가 지운 댓글(deletedAt)은 카운트가 이미 내려가 있으므로
   * 또 내리지 않는다 — 이중감소 방지.
   */
  async hideComment(commentId: bigint, dto: ModerationActionDto) {
    const comment = await this.prisma.comment.findUnique({ where: { id: commentId } });
    if (!comment) throw new NotFoundException({ code: 'NOT_FOUND', message: '댓글을 찾을 수 없음' });

    if (comment.hiddenAt == null) {
      const countAlreadyDropped = comment.deletedAt != null;
      await this.prisma.$transaction([
        this.prisma.comment.update({ where: { id: commentId }, data: { hiddenAt: new Date() } }),
        ...(countAlreadyDropped
          ? []
          : [this.prisma.trip.updateMany({ where: { id: comment.tripId, commentCount: { gt: 0 } }, data: { commentCount: { decrement: 1 } } })]),
      ]);
    }
    await this.resolveReportIfRequested(dto.reportId);
    const after = await this.prisma.comment.findUnique({ where: { id: commentId }, select: { hiddenAt: true } });
    return { commentId: commentId.toString(), hidden: true, hiddenAt: after?.hiddenAt ?? null, reason: dto.reason ?? null };
  }

  /** 댓글 숨김 해제 — commentCount 를 되돌린다(작성자가 그 사이 삭제했으면 올리지 않는다). */
  async unhideComment(commentId: bigint) {
    const comment = await this.prisma.comment.findUnique({ where: { id: commentId } });
    if (!comment) throw new NotFoundException({ code: 'NOT_FOUND', message: '댓글을 찾을 수 없음' });

    if (comment.hiddenAt != null) {
      const stillDeleted = comment.deletedAt != null;
      await this.prisma.$transaction([
        this.prisma.comment.update({ where: { id: commentId }, data: { hiddenAt: null } }),
        ...(stillDeleted
          ? []
          : [this.prisma.trip.update({ where: { id: comment.tripId }, data: { commentCount: { increment: 1 } } })]),
      ]);
    }
    return { commentId: commentId.toString(), hidden: false, hiddenAt: null };
  }

  /**
   * 사용자 정지 — `status='suspended'` + **토큰 무효화**.
   *
   * status 만 바꾸면 이미 발급된 토큰으로 계속 활동할 수 있다. 탈퇴(AccountService.confirmDeletion)가
   * 쓰는 것과 같은 메커니즘을 재사용한다: `tokenVersion++` 로 기존 refresh 를 전부 무효화하고
   * RefreshToken row 도 즉시 revoke 한다.
   *
   * ⚠️ 남는 창: JwtAuthGuard 는 요청마다 DB 를 보지 않으므로(서명만 검증) **이미 발급된 access
   * 토큰은 만료까지(JWT_ACCESS_TTL=900s, 15분) 살아 있다.** 이걸 즉시 끊으려면 전 요청에 DB 조회
   * 1회를 얹어야 해서, 15분 창을 받아들이는 쪽을 택했다 — refresh 가 막혀 있어 그 뒤로는 재발급이
   * 안 되고, 15분이면 모더레이션 목적에는 충분하다(설계 결정, 즉시 차단이 필요하면 별건으로).
   *
   * 탈퇴한 계정(status='deleted')은 정지시키지 않는다 — tombstone 을 덮어쓰면 탈퇴 이력이 흐려진다.
   */
  async suspendUser(userId: bigint, dto: ModerationActionDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, status: true, deletedAt: true } });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: '사용자를 찾을 수 없음' });
    if (user.deletedAt || user.status === USER_STATUS.DELETED) {
      throw new ConflictException({ code: 'ACCOUNT_DELETED', message: '이미 탈퇴한 계정은 정지할 수 없음' });
    }

    if (user.status !== USER_STATUS.SUSPENDED) {
      await this.prisma.$transaction([
        this.prisma.user.update({
          where: { id: userId },
          data: { status: USER_STATUS.SUSPENDED, tokenVersion: { increment: 1 } },
        }),
        this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
      ]);
    }
    await this.resolveReportIfRequested(dto.reportId);
    return { userId: userId.toString(), status: USER_STATUS.SUSPENDED, suspended: true, reason: dto.reason ?? null };
  }

  /**
   * 정지 해제 — `status='active'` 복귀. 토큰은 되살리지 않는다(정지 때 revoke 된 상태 그대로).
   * 사용자는 다시 로그인하면 되고, 해제 즉시 예전 토큰이 부활하는 것보다 그쪽이 안전하다.
   */
  async unsuspendUser(userId: bigint) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, status: true, deletedAt: true } });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: '사용자를 찾을 수 없음' });
    if (user.deletedAt || user.status === USER_STATUS.DELETED) {
      throw new ConflictException({ code: 'ACCOUNT_DELETED', message: '탈퇴한 계정은 복구할 수 없음' });
    }
    if (user.status !== USER_STATUS.ACTIVE) {
      await this.prisma.user.update({ where: { id: userId }, data: { status: USER_STATUS.ACTIVE } });
    }
    return { userId: userId.toString(), status: USER_STATUS.ACTIVE, suspended: false };
  }

  // ── 문의 ──────────────────────────────────────────────
  createInquiry(userId: bigint, dto: CreateInquiryDto) {
    return this.prisma.inquiry.create({ data: { userId, kind: dto.kind, body: dto.body } });
  }

  /**
   * 내 문의 내역 — 답변까지 함께 본다(⑤').
   *
   * ⚠️ 예전엔 Prisma row 를 그대로 반환했다. 이제 **명시 매핑**으로 바꾼다 — `repliedBy`(답변한 운영자
   * 내부 id)를 사용자에게 내보낼 이유가 없기 때문이다. 계약을 **좁히는** 방향이라 기존 필드는
   * 하나도 바뀌지 않는다(무회귀). 정렬은 최신순 그대로.
   *
   * 페이지네이션은 두지 않는다 — 한 사용자의 문의는 소량이고, 기존 계약이 배열이라 래퍼로 바꾸면
   * 프론트가 깨진다(필요해지면 별건으로).
   */
  async listMyInquiries(userId: bigint) {
    const rows = await this.prisma.inquiry.findMany({ where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    return rows.map((i) => ({
      id: i.id.toString(),
      userId: i.userId?.toString() ?? null,
      kind: i.kind,
      body: i.body,
      status: i.status,
      createdAt: i.createdAt,
      adminReply: i.adminReply,   // 미답변이면 null
      repliedAt: i.repliedAt,     // 미답변이면 null
      // repliedBy 는 의도적으로 제외 — 운영자 내부 id 는 감사용으로 DB 에만 남긴다.
    }));
  }

  // ── ⑤' 문의·피드백 운영자 읽기/답변 (2026-09-17) ──────────
  /**
   * 운영자 문의함. 예전엔 접수(POST /inquiries)와 본인 조회(GET /inquiries/me)만 있어서
   * **아무도 읽지 않는 채 DB 에만 쌓였다**(피드백도 같은 상태였다 — 아래 listFeedbacks).
   *
   * 조인은 §3-2 스칼라 FK 정책대로 batch findMany($queryRaw 아님 — listReports 와 같은 패턴).
   * 탈퇴한 문의자는 `userId=null` 로 de-link 되므로(AccountService.runMiscTarget) `user: null` 로 내려
   * 운영자가 "답변할 곳이 없는 건"을 구분할 수 있게 한다.
   */
  async listInquiries(dto: ListInquiriesQueryDto) {
    const page = dto.page ?? DEFAULT_PAGE;
    const pageSize = dto.pageSize ?? DEFAULT_PAGE_SIZE;
    const where = {
      ...(dto.status ? { status: dto.status } : {}),
      ...(dto.kind ? { kind: dto.kind } : {}),
    };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.inquiry.count({ where }),
      this.prisma.inquiry.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: toSkip(page, pageSize),
        take: pageSize,
      }),
    ]);

    const userIds = [...new Set(rows.map((r) => r.userId).filter((v): v is bigint => v != null))];
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, nickname: true, status: true } })
      : [];
    const userById = new Map(users.map((u) => [u.id.toString(), u]));

    const items = rows.map((i) => ({
      id: i.id.toString(),
      kind: i.kind,
      body: i.body,
      status: i.status,
      createdAt: i.createdAt,
      adminReply: i.adminReply,
      repliedAt: i.repliedAt,
      repliedBy: i.repliedBy?.toString() ?? null, // 운영자 화면에는 노출(감사) — 사용자 응답과 다름
      // 탈퇴자(userId=null)는 user:null — 답변해도 볼 사람이 없다는 걸 운영자가 알아야 한다.
      user: i.userId ? { id: i.userId.toString(), nickname: userById.get(i.userId.toString())?.nickname ?? null } : null,
    }));

    return paginateWithTotal(items, page, pageSize, total);
  }

  /**
   * 문의 답변 — 본문 저장 + `open → answered` 자동 전이.
   * 재답변(answered → answered)은 **덮어쓰기로 허용**한다(오타 정정 등). 그래서 전이표를 그대로
   * 쓰지 않고 여기서 따로 판정한다 — INQUIRY_TRANSITIONS 의 answered 는 ['closed'] 뿐이다.
   * 이미 종결(closed)된 문의에는 답변하지 않는다(409) — 닫힌 건을 조용히 되살리지 않기 위해.
   */
  async replyInquiry(inquiryId: bigint, adminId: bigint, dto: ReplyInquiryDto) {
    const inquiry = await this.prisma.inquiry.findUnique({ where: { id: inquiryId } });
    if (!inquiry) throw new NotFoundException({ code: 'NOT_FOUND', message: '문의를 찾을 수 없음' });
    if ((inquiry.status as InquiryStatus) === 'closed') {
      throw new ConflictException({ code: 'INQUIRY_CLOSED', message: '종결된 문의에는 답변할 수 없음' });
    }

    const updated = await this.prisma.inquiry.update({
      where: { id: inquiryId },
      data: { adminReply: dto.reply, repliedAt: new Date(), repliedBy: adminId, status: 'answered' },
    });
    return {
      id: updated.id.toString(),
      status: updated.status,
      adminReply: updated.adminReply,
      repliedAt: updated.repliedAt,
      repliedBy: updated.repliedBy?.toString() ?? null,
    };
  }

  /**
   * 문의 상태 직접 변경 — 주 용도는 **무답변 종결**(스팸·중복). 전이 검증은 Report 와 같은 패턴.
   * 같은 상태로의 전이는 멱등(현재 문의를 그대로 반환).
   */
  async updateInquiryStatus(inquiryId: bigint, next: InquiryStatus) {
    const inquiry = await this.prisma.inquiry.findUnique({ where: { id: inquiryId } });
    if (!inquiry) throw new NotFoundException({ code: 'NOT_FOUND', message: '문의를 찾을 수 없음' });

    const current = inquiry.status as InquiryStatus;
    if (current === next) return { id: inquiry.id.toString(), status: current };
    if (!(INQUIRY_TRANSITIONS[current] ?? []).includes(next)) {
      throw new ConflictException({
        code: 'INVALID_TRANSITION',
        message: `'${current}' → '${next}' 전이는 허용되지 않음`,
      });
    }
    const updated = await this.prisma.inquiry.update({ where: { id: inquiryId }, data: { status: next } });
    return { id: updated.id.toString(), status: updated.status };
  }

  /**
   * 운영자 피드백함 — **읽기 전용**(답변 없음).
   *
   * 피드백에 답변 루프를 두지 않은 이유: 사용자가 본인 피드백을 다시 볼 경로가 아예 없고
   * (`/settings/feedback/me` 류 없음), 탈퇴 시 피드백 행은 하드삭제된다. 답변을 저장해도 보여줄
   * 화면이 없다 — 답변이 필요한 건은 문의(POST /inquiries)로 유도하는 게 구조에 맞다.
   * 그래도 목록은 필요하다: 없으면 피드백이 write-only 블랙홀로 남는다.
   */
  async listFeedbacks(dto: ListFeedbacksQueryDto) {
    const page = dto.page ?? DEFAULT_PAGE;
    const pageSize = dto.pageSize ?? DEFAULT_PAGE_SIZE;
    const where = dto.type ? { type: dto.type } : {};

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.feedback.count({ where }),
      this.prisma.feedback.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: toSkip(page, pageSize),
        take: pageSize,
      }),
    ]);

    // Feedback.userId 는 NOT NULL 이고 탈퇴 시 행째 삭제되므로 문의와 달리 orphan 이 없다.
    const userIds = [...new Set(rows.map((r) => r.userId))];
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, nickname: true } })
      : [];
    const nickById = new Map(users.map((u) => [u.id.toString(), u.nickname]));

    const items = rows.map((f) => ({
      id: f.id.toString(),
      type: f.type,
      content: f.content,
      createdAt: f.createdAt,
      user: { id: f.userId.toString(), nickname: nickById.get(f.userId.toString()) ?? null },
    }));

    return paginateWithTotal(items, page, pageSize, total);
  }
}
