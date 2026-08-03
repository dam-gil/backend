/**
 * COM-DATA-003 완료기준 검증 — "서로 다른 지역 표기를 하나의 내부 지역 ID로 연결할 수 있다."
 * 사용법 (backend/ 디렉터리에서, dev-db 가 떠 있고 npm run regions:seed 를 먼저 실행해야 함):
 *   npm run regions:verify
 */
import '../src/config/load-env';
import { assertNotProduction } from './lib/guard-not-production';
assertNotProduction('regions:verify');
import { PrismaClient } from '@prisma/client';
import { RegionsService } from '../src/modules/regions/regions.service';

const prisma = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}&pgbouncer=true` });

let pass = 0;
let fail = 0;

function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

async function main() {
  const service = new RegionsService(prisma as any);

  // 1) "강릉" / TourAPI(area=32,sigungu=1) / "강릉시" → 같은 내부 ID
  const byText1 = await service.resolveRegion({ type: 'text', value: '강릉' });
  const byTourApi = await service.resolveRegion({ type: 'tourapi', areaCode: 32, sigunguCode: 1 });
  const byText2 = await service.resolveRegion({ type: 'text', value: '강릉시' });
  check(
    '"강릉" / TourAPI(32,1) / "강릉시" → 동일 내부 ID',
    !!byText1 && !!byTourApi && !!byText2 && byText1.id === byTourApi.id && byTourApi.id === byText2.id,
    `강릉=${byText1?.id}, tourapi=${byTourApi?.id}, 강릉시=${byText2?.id}`,
  );

  // 2) "묵호" → 동해시 내부 ID
  const mukho = await service.resolveRegion({ type: 'text', value: '묵호' });
  const donghae = await service.resolveRegion({ type: 'tourapi', areaCode: 32, sigunguCode: 3 });
  check('"묵호" → 동해시(강원) 내부 ID', !!mukho && !!donghae && mukho.id === donghae.id, `묵호=${mukho?.id}, 동해시=${donghae?.id}`);

  // 3) "황리단길" → 경주시 내부 ID
  const hwangnidangil = await service.resolveRegion({ type: 'text', value: '황리단길' });
  const gyeongju = await service.resolveRegion({ type: 'tourapi', areaCode: 35, sigunguCode: 2 });
  check(
    '"황리단길" → 경주시(경북) 내부 ID',
    !!hwangnidangil && !!gyeongju && hwangnidangil.id === gyeongju.id,
    `황리단길=${hwangnidangil?.id}, 경주시=${gyeongju?.id}`,
  );

  // 4) 존재하지 않는 입력 → 명확한 미스(REGION_NOT_FOUND)
  const missing = await service.resolveRegion({ type: 'text', value: '존재안함' });
  let threwWithCode: string | null = null;
  try {
    await service.resolveRegionOrThrow({ type: 'text', value: '존재안함' });
  } catch (e: any) {
    threwWithCode = e?.response?.code ?? null;
  }
  check('"존재안함" → resolveRegion null + resolveRegionOrThrow 404 REGION_NOT_FOUND', missing === null && threwWithCode === 'REGION_NOT_FOUND', `code=${threwWithCode}`);

  // 5) 시군구 → 시도 집계(광역/시군구 양방향)
  const gangneungSido = await service.getSido(byTourApi!.id);
  const gangwonSido = await service.resolveRegion({ type: 'text', value: '강원' });
  check('강릉시 → 소속 시도(강원) 조회', !!gangneungSido && !!gangwonSido && gangneungSido.id === gangwonSido.id, `강릉의 시도=${gangneungSido?.id}, 강원=${gangwonSido?.id}`);

  const gangwonSigunguList = await service.listSigungu(gangwonSido!.id);
  check(
    '강원(시도) → 소속 시군구 목록에 강릉시 포함(반대 방향 집계)',
    gangwonSigunguList.some((r) => r.id === byTourApi!.id) && gangwonSigunguList.length === 18,
    `시군구 개수=${gangwonSigunguList.length}`,
  );

  console.log(`\n${pass}/${pass + fail} 통과`);
  if (fail > 0) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
