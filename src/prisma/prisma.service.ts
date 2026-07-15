import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit() {
    // DB 미기동이어도 앱은 부팅되도록 연결 실패를 삼킨다(health 가 상태 보고).
    // Prisma 는 기본적으로 lazy-connect 라 첫 쿼리에서 재시도된다.
    try {
      await this.$connect();
      this.logger.log('PostgreSQL connected');
    } catch (e) {
      this.logger.warn(`PostgreSQL not reachable yet: ${(e as Error).message}`);
    }
  }

  /** health 체크용 경량 핑 */
  async ping(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }
}
