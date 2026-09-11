import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * 닉네임 중복 사전검사 — signup·updateMe 공용.
 *
 * DB 에는 부분 유니크 인덱스(`users_nickname_active_key`, WHERE "deletedAt" IS NULL)가 있지만,
 * **Prisma 가 부분 인덱스를 인지하지 못해** 충돌 시 P2002 로 매핑되는지 신뢰할 수 없다
 * (스키마에 표현할 방법이 없어 수동 SQL 로 둔 인덱스다). 그래서 애플리케이션에서 미리 확인해
 * 명확한 400 NICKNAME_TAKEN 을 준다. DB 인덱스는 동시 요청 경합을 막는 backstop 이다.
 *
 * ⚠️ 활성 유저만 본다 — 탈퇴 시 닉네임이 '(탈퇴한 사용자)' 로 덮어써져 tombstone 끼리는 항상
 * 중복이므로, 탈퇴자를 포함해 검사하면 아무도 그 값을 못 쓰게 된다(의미도 맞지 않는다).
 */
export async function assertNicknameAvailable(
  prisma: PrismaService,
  nickname: string,
  /** 수정 시 본인은 제외한다 — 닉네임을 그대로 두고 bio 만 바꾸는 경우를 막지 않기 위해. */
  excludeUserId?: bigint,
): Promise<void> {
  const taken = await prisma.user.findFirst({
    where: {
      nickname,
      deletedAt: null,
      ...(excludeUserId != null ? { id: { not: excludeUserId } } : {}),
    },
    select: { id: true },
  });
  if (taken) {
    throw new BadRequestException({
      code: 'NICKNAME_TAKEN',
      message: '이미 사용 중인 닉네임입니다.',
      detail: { nickname },
    });
  }
}
