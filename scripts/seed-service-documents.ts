/**
 * MP-BE-020 흡수(P6) — 서비스 문서(사용가이드/이용약관/개인정보처리방침) 초기 활성 버전 시드(멱등,
 * 재실행 안전 — 이미 활성 버전이 있는 documentType은 건드리지 않음). 이후 버전 갱신은
 * POST /settings/documents(관리자 전용, AdminGuard)로.
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있어야 함): npm run documents:seed
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('documents:seed');
import { PrismaClient, ServiceDocumentType } from '@prisma/client';

// 별도 PrismaClient 로 PGlite 공유 연결에 붙을 때 prepared-statement 오염 방지(세션 메모리 참고)
const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}&pgbouncer=true` });

const INITIAL_DOCUMENTS: { documentType: ServiceDocumentType; version: string; url: string }[] = [
  { documentType: 'guide', version: '1.0', url: 'https://damgil.example.com/docs/guide/1.0' },
  { documentType: 'terms', version: '1.0', url: 'https://damgil.example.com/docs/terms/1.0' },
  { documentType: 'privacy_policy', version: '1.0', url: 'https://damgil.example.com/docs/privacy/1.0' },
];

async function main() {
  let created = 0;
  let skipped = 0;
  for (const doc of INITIAL_DOCUMENTS) {
    const existing = await prisma.serviceDocument.findFirst({ where: { documentType: doc.documentType, isActive: true } });
    if (existing) {
      skipped++;
      continue;
    }
    await prisma.serviceDocument.create({ data: { ...doc, effectiveAt: new Date(), isActive: true } });
    created++;
  }
  console.log(`시드 완료 — 생성 ${created}건, 이미 활성 버전 있어 건너뜀 ${skipped}건`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
