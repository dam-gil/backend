import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  CreateInquiryDto,
  CreateReportDto,
  REPORT_TRANSITIONS,
  ReportStatus,
  ReportTargetType,
} from './dto/moderation.dto';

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

  // ── 문의 ──────────────────────────────────────────────
  createInquiry(userId: bigint, dto: CreateInquiryDto) {
    return this.prisma.inquiry.create({ data: { userId, kind: dto.kind, body: dto.body } });
  }

  listMyInquiries(userId: bigint) {
    return this.prisma.inquiry.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } });
  }
}
