import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * 양방향 차단 제외 공통 필터 (03_PRIVACY_SECURITY §5·§11).
 * 피드/댓글/상세 조회에서 "내가 차단한" + "나를 차단한" 사용자를 함께 제외한다.
 * B7(모더레이션)의 /blocks 가 채우는 Block 테이블을 그대로 소비 — 지금은 비어 있어도 안전.
 */
@Injectable()
export class BlockFilterService {
  constructor(private readonly prisma: PrismaService) {}

  /** userId 기준 상호 차단 상대 id 목록(중복 제거). 조회 where 에 notIn 으로 사용. */
  async blockedIds(userId: bigint): Promise<bigint[]> {
    const rows = await this.prisma.block.findMany({
      where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true },
    });
    const ids = new Set<bigint>();
    for (const r of rows) {
      if (r.blockerId !== userId) ids.add(r.blockerId);
      if (r.blockedId !== userId) ids.add(r.blockedId);
    }
    return [...ids];
  }
}
