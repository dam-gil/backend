import { resolveAppEnv } from '../../src/config/app-env';

/**
 * AI-SRV-001 ③ — 시드/verify/try 스크립트 공통 가드. 실수로 운영 DB(APP_ENV=production)에 대고
 * 실행하면 테스트·시드 데이터가 그대로 들어가버리므로, 스크립트 시작 직후(DB 접근 전)에 호출해서
 * 즉시 종료시킨다. `../src/config/load-env`를 먼저 import 해서 APP_ENV 가 정규화된 뒤 호출할 것.
 */
export function assertNotProduction(
  scriptName: string,
  opts?: {
    /**
     * 운영에서 **의도적으로** 돌려야 하는 스크립트만 true 로 넘긴다(예: 축제 정기동기화 크론).
     * 호출부가 `--force-production` 같은 명시 플래그를 요구하게 만들어서, 가드를 통째로 걷어내는
     * 대신 "플래그를 준 실행"만 통과시킨다 — 나머지 스크립트의 보호막은 그대로 남는다.
     */
    allowProduction?: boolean;
  },
): void {
  const appEnv = resolveAppEnv();
  if (appEnv === 'production' && opts?.allowProduction) {
    console.warn(
      `⚠️  ${scriptName}: --force-production 으로 운영(APP_ENV=production) 실행 — 의도한 것인지 확인할 것.`,
    );
    return;
  }
  if (appEnv === 'production') {
    console.error(`❌ ${scriptName} 는 production(APP_ENV=production) 환경에서 실행할 수 없습니다 — 테스트/시드 데이터가 운영 DB로 들어가는 걸 막는 가드입니다.`);
    process.exit(1);
  }
}
