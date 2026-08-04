/**
 * COM-DATA-003 지역 코드 표준화 — TourRegion/TourRegionAlias 시드(멱등, 재실행 안전).
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run regions:seed
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('regions:seed');
import { PrismaClient } from '@prisma/client';
import { RegionsService } from '../src/modules/regions/regions.service';

// 별도 PrismaClient 로 PGlite 공유 연결에 붙을 때 prepared-statement 오염 방지(세션 메모리 참고)
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}&pgbouncer=true` });

async function main() {
  const service = new RegionsService(prisma as any);
  const result = await service.seed();
  console.log(`시드 완료 — region upsert 호출 ${result.regions}건, alias upsert 호출 ${result.aliases}건`);
  const regionTotal = await prisma.tourRegion.count();
  const aliasTotal = await prisma.tourRegionAlias.count();
  console.log(`현재 테이블 row 수 — regions=${regionTotal}, region_aliases=${aliasTotal}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
