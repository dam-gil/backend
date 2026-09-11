import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountService } from '../moderation/account.service';
import { ALL_AGREEMENT_DOC_TYPES, AGREEMENT_VERSION, REQUIRED_AGREEMENTS } from './agreements.constants';
import { UpdateAgreementsDto } from './dto/agreements.dto';
import { UpdateMeDto } from './dto/update-me.dto';
import { UpdateProfileDto } from './dto/profile.dto';
import { assertNicknameAvailable } from './nickname.guard';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly account: AccountService,
  ) {}

  /** 내 정보 + 취향 프로필 (비밀번호 해시는 절대 노출 금지) — MP-BE-001: 이름·소개·식별자 포함. */
  async me(userId: bigint) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, nickname: true, bio: true, provider: true, status: true, createdAt: true, updatedAt: true },
    });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: '사용자를 찾을 수 없음' });
    const profile = await this.prisma.userProfile.findUnique({ where: { userId } });
    return { ...user, profile };
  }

  /** User 본체 수정(닉네임·소개, MP-BE-002) — 변경 시 updatedAt 자동 갱신(@updatedAt). 본인만(JWT 소유자 스코프). */
  async updateMe(userId: bigint, dto: UpdateMeDto) {
    if (dto.nickname === undefined && dto.bio === undefined) return this.me(userId);
    // 본인은 제외 — 닉네임을 그대로 두고 bio 만 수정하는 경우가 막히면 안 된다.
    if (dto.nickname !== undefined) await assertNicknameAvailable(this.prisma, dto.nickname, userId);
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.nickname !== undefined ? { nickname: dto.nickname } : {}),
        ...(dto.bio !== undefined ? { bio: dto.bio } : {}),
      },
      select: { id: true, email: true, nickname: true, bio: true, provider: true, status: true, createdAt: true, updatedAt: true },
    });
    return user;
  }

  /** 온보딩/취향 프로필 upsert */
  async updateProfile(userId: bigint, dto: UpdateProfileDto) {
    return this.prisma.userProfile.upsert({
      where: { userId },
      create: { userId, ...dto },
      update: { ...dto },
    });
  }

  /** 항목별 현재 동의 상태 — docType 별 최신(agreedAt desc, id desc) row 만 추림. */
  async getAgreements(userId: bigint) {
    const rows = await this.prisma.userAgreement.findMany({
      where: { userId },
      orderBy: [{ agreedAt: 'desc' }, { id: 'desc' }],
    });
    const latest = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      if (!latest.has(row.docType)) latest.set(row.docType, row);
    }
    return [...latest.values()].sort((a, b) => a.docType.localeCompare(b.docType));
  }

  /**
   * 동의 변경 — 기존 row 를 update 하지 않고 항상 새 row 를 insert(PIPA: append-only 이력 보존).
   * 필수 약관(terms/privacy/age14) 철회는 거부 — 철회하려면 회원탈퇴로.
   */
  async updateAgreements(userId: bigint, dto: UpdateAgreementsDto) {
    const entries = Object.entries(dto).filter(([, v]) => v !== undefined) as [string, boolean][];
    if (!entries.length) {
      throw new BadRequestException({ code: 'VALIDATION', message: '변경할 동의 항목이 없음' });
    }
    for (const [docType, agreed] of entries) {
      if (!(ALL_AGREEMENT_DOC_TYPES as readonly string[]).includes(docType)) {
        throw new BadRequestException({ code: 'VALIDATION', message: `알 수 없는 동의 항목: ${docType}` });
      }
      if (!agreed && (REQUIRED_AGREEMENTS as readonly string[]).includes(docType)) {
        throw new BadRequestException({
          code: 'AGREEMENT_REQUIRED_CANNOT_WITHDRAW',
          message: `필수 약관은 철회할 수 없음(회원탈퇴로 처리): ${docType}`,
        });
      }
    }

    await this.prisma.userAgreement.createMany({
      data: entries.map(([docType, agreed]) => ({ userId, docType, version: AGREEMENT_VERSION, agreed })),
    });
    return this.getAgreements(userId);
  }

  /** 동의 변경 이력 전체(append-only 전체 row, 최신순) */
  async getAgreementHistory(userId: bigint) {
    return this.prisma.userAgreement.findMany({
      where: { userId },
      orderBy: [{ agreedAt: 'desc' }, { id: 'desc' }],
    });
  }

  /**
   * 계정 + 데이터 삭제 — B7 AccountService 로 위임(개인정보 비식별 + 콘텐츠·미디어 하드삭제,
   * 신고 기록 분리보관). DELETE /account 와 동일 동작 (03_PRIVACY_SECURITY §7).
   */
  deleteAccount(userId: bigint) {
    return this.account.deleteAccount(userId);
  }
}
