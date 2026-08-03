/**
 * AI-SRV-001 완료기준 검증 — "각 환경이 독립적으로 실행되고 데이터와 설정이 분리된다."
 * 실제 코드(src/config/app-env.ts, load-env.ts, scripts/lib/guard-not-production.ts)를 그대로
 * 실행해서 확인한다(재구현 아님). 프로파일별 실제 스테이징/운영 DB는 없어도 되게, ①②는 그
 * "메커니즘"(정규화 규칙·파일 캐스케이딩)을 실제 코드로 실측하고, ③은 실제 시드 스크립트를
 * 자식 프로세스로 진짜 실행해서 가드가 실제로 막는지/안 막는지 둘 다 확인한다.
 * 사용법: npm run env:verify (dev-db 가 떠 있어야 함 — ③ 검증이 실제로 시드를 1회 재실행함)
 */
import '../src/config/load-env';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { resolveAppEnv, logLevelsFor } from '../src/config/app-env';
import { assertNotProduction } from './lib/guard-not-production';

// 이 스크립트 자체도 가드 대상 — ③ 검증이 "local(APP_ENV 미설정)" 자식 프로세스를 실제로 한 번 실행해
// 진짜 시드를 쓰는데, 그 자식은 DATABASE_URL 등 나머지 env 는 부모(이 프로세스)로부터 그대로 물려받음
// — 이 스크립트 자체를 운영에서 돌리면 그 상속된 DATABASE_URL 이 운영 DB일 수 있어 위험.
assertNotProduction('env:verify');

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, detail?: string) {
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'} — ${label}${detail ? ` (${detail})` : ''}`);
  if (ok) pass++;
  else fail++;
}

function withAppEnv<T>(value: string | undefined, fn: () => T): T {
  const prev = process.env.APP_ENV;
  if (value === undefined) delete process.env.APP_ENV;
  else process.env.APP_ENV = value;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prev;
  }
}

function main() {
  // ── ① 환경 분리 — resolveAppEnv() 정규화 규칙 ──────────────────────────────────
  check('APP_ENV 미설정 → local(안전한 기본값)', withAppEnv(undefined, resolveAppEnv) === 'local');
  check('APP_ENV=staging → staging', withAppEnv('staging', resolveAppEnv) === 'staging');
  check('APP_ENV=production → production', withAppEnv('production', resolveAppEnv) === 'production');
  check('알 수 없는 값(오타 등) → local 로 안전 폴백(운영으로 오판 안 함)', withAppEnv('produciton', resolveAppEnv) === 'local');

  // ── ④ 로그 레벨 — production 만 debug 제외 ────────────────────────────────────
  check('local 로그레벨에 debug 포함', logLevelsFor('local').includes('debug'));
  check('staging 로그레벨에 debug 포함', logLevelsFor('staging').includes('debug'));
  check('production 로그레벨엔 debug 없음(노이즈 축소)', !logLevelsFor('production').includes('debug'));
  check('production 도 error/warn/log 는 포함(장애 시 무음 아님)', ['error', 'warn', 'log'].every((l) => logLevelsFor('production').includes(l as any)));

  // ── ② DB·설정 분리 — .env.{profile} 파일이 실제로 우선 로드되는지(자식 프로세스로 모듈 캐시 새로) ──
  const markerPath = path.resolve(process.cwd(), '.env.staging');
  const alreadyExisted = fs.existsSync(markerPath);
  const backup = alreadyExisted ? fs.readFileSync(markerPath, 'utf8') : null;
  fs.writeFileSync(markerPath, 'ENV_PROFILE_MARKER=from-staging-file\n');
  try {
    const probeScript = `
      require('ts-node/register/transpile-only');
      require('${path.resolve(__dirname, '../src/config/load-env').replace(/\\/g, '\\\\')}');
      console.log(JSON.stringify({ appEnv: process.env.APP_ENV, marker: process.env.ENV_PROFILE_MARKER }));
    `;
    const out = execFileSync(process.execPath, ['-e', probeScript], {
      cwd: process.cwd(),
      env: { ...process.env, APP_ENV: 'staging' },
      encoding: 'utf8',
    });
    const parsed = JSON.parse(out.trim().split('\n').pop()!);
    check('APP_ENV=staging 로 부팅하면 .env.staging 이 실제로 로드됨(별도 설정 적용 확인)', parsed.appEnv === 'staging' && parsed.marker === 'from-staging-file', `parsed=${JSON.stringify(parsed)}`);
  } finally {
    if (alreadyExisted && backup !== null) fs.writeFileSync(markerPath, backup);
    else fs.unlinkSync(markerPath);
  }

  // ── ③ 테스트 데이터 운영 유입 차단 — 실제 시드 스크립트를 자식 프로세스로 진짜 실행 ──────────
  const seedScript = path.resolve(__dirname, 'seed-regions.ts');
  try {
    execFileSync('npx', ['ts-node', '--compiler-options', '{"module":"commonjs"}', seedScript], {
      cwd: process.cwd(),
      env: { ...process.env, APP_ENV: 'production' },
      encoding: 'utf8',
      stdio: 'pipe',
    });
    check('production 프로파일에서 시드 스크립트가 가드로 차단됨', false, '차단 안 되고 정상 종료됨 — 심각');
  } catch (e: any) {
    const stderr = String(e.stderr ?? '');
    check(
      'production 프로파일에서 시드 스크립트가 가드로 차단됨(exit≠0 + 가드 메시지)',
      e.status !== 0 && stderr.includes('production') && stderr.includes('가드'),
      `exit=${e.status}, stderr=${stderr.trim().slice(0, 200)}`,
    );
  }

  // local(기본, APP_ENV 미설정)에서는 가드가 안 막고 정상 실행되는지 — seed-regions.ts 는 멱등이라 안전.
  const localEnv = { ...process.env };
  delete localEnv.APP_ENV;
  const localOut = execFileSync('npx', ['ts-node', '--compiler-options', '{"module":"commonjs"}', seedScript], {
    cwd: process.cwd(),
    env: localEnv,
    encoding: 'utf8',
  });
  check('local(기본) 프로파일에서는 가드에 안 막히고 정상 실행됨(무회귀)', localOut.includes('시드 완료'), `out=${localOut.trim().slice(-120)}`);

  console.log(`\n${pass}/${pass + fail} 통과`);
  if (fail > 0) process.exitCode = 1;
}

main();
