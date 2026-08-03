import { resolveAppEnv } from '../../src/config/app-env';

/**
 * AI-SRV-001 ③ — 시드/verify/try 스크립트 공통 가드. 실수로 운영 DB(APP_ENV=production)에 대고
 * 실행하면 테스트·시드 데이터가 그대로 들어가버리므로, 스크립트 시작 직후(DB 접근 전)에 호출해서
 * 즉시 종료시킨다. `../src/config/load-env`를 먼저 import 해서 APP_ENV 가 정규화된 뒤 호출할 것.
 */
export function assertNotProduction(scriptName: string): void {
  const appEnv = resolveAppEnv();
  if (appEnv === 'production') {
    console.error(`❌ ${scriptName} 는 production(APP_ENV=production) 환경에서 실행할 수 없습니다 — 테스트/시드 데이터가 운영 DB로 들어가는 걸 막는 가드입니다.`);
    process.exit(1);
  }
}
