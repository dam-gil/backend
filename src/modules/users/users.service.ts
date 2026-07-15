import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AccountService } from '../moderation/account.service';
import { UpdateProfileDto } from './dto/profile.dto';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly account: AccountService,
  ) {}

  /** 내 정보 + 취향 프로필 (비밀번호 해시는 절대 노출 금지) */
  async me(userId: bigint) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, nickname: true, provider: true, status: true, createdAt: true },
    });
    if (!user) throw new NotFoundException({ code: 'NOT_FOUND', message: '사용자를 찾을 수 없음' });
    const profile = await this.prisma.userProfile.findUnique({ where: { userId } });
    return { ...user, profile };
  }

  /** 온보딩/취향 프로필 upsert */
  async updateProfile(userId: bigint, dto: UpdateProfileDto) {
    return this.prisma.userProfile.upsert({
      where: { userId },
      create: { userId, ...dto },
      update: { ...dto },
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
