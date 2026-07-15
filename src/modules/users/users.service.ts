import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { UpdateProfileDto } from './dto/profile.dto';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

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
   * 계정 삭제 — 즉시 soft delete(deletedAt 마킹).
   * 실제 개인정보·S3 미디어 하드삭제 배치는 B7 에서 (03_PRIVACY_SECURITY §7).
   */
  async deleteAccount(userId: bigint) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { deletedAt: new Date(), status: 'deleted' },
    });
    return { deleted: true };
  }
}
