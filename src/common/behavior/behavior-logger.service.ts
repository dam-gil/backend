import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface BehaviorEvent {
  userId?: bigint | null;
  action: string;
  contentId?: string | null;
  weight?: number;
  categoryCode?: string | null;
  regionId?: number | null;
  meta?: Record<string, unknown> | null;
}

/**
 * MAP-BE-014 — 행동 이벤트 적재(best-effort, §2-6).
 *
 * ⚠️ 이 서비스는 **절대 throw 하지 않는다**. 지도 조회·찜 같은 사용자 기능이 "분석 로그가 안 써져서"
 * 실패하면 안 되기 때문(완료조건에 명시). 호출부는 await 하지 말고 fire-and-forget 으로 쓰거나,
 * await 하더라도 실패가 조용히 무시된다는 걸 전제로 쓴다.
 *
 * 기존 RecommendService.logBehavior()(POST /behaviors)는 사용자가 명시적으로 호출하는 API 라
 * 실패를 알려줘야 해서 그대로 두고, 여기 것은 "서버가 곁다리로 남기는 로그" 전용이다.
 */
@Injectable()
export class BehaviorLoggerService {
  private readonly logger = new Logger(BehaviorLoggerService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 실패해도 조용히 삼킨다(경고 로그만). 반환값 없음 — 성공 여부에 로직이 의존하면 안 됨. */
  async log(event: BehaviorEvent): Promise<void> {
    try {
      await this.prisma.behaviorLog.create({
        data: {
          userId: event.userId ?? null,
          action: event.action,
          contentId: event.contentId ?? null,
          weight: event.weight ?? 1.0,
          categoryCode: event.categoryCode ?? null,
          regionId: event.regionId ?? null,
          meta: (event.meta ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
    } catch (e) {
      this.logger.warn(`행동 이벤트 적재 실패(무시): action=${event.action} ${(e as Error).message}`);
    }
  }

  /** await 없이 쏘는 용도 — 호출부 가독성을 위해 명시적 이름을 준다. */
  fire(event: BehaviorEvent): void {
    void this.log(event);
  }
}
