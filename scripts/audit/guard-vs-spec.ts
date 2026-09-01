/**
 * 런타임 가드 ↔ Swagger security 선언 대조.
 *
 * "Swagger 에 security 가 없다"가 곧 "공개 API"는 아니다 — @UseGuards(JwtAuthGuard) 는 붙었는데
 * @ApiBearerAuth 를 안 단 라우트는 **런타임엔 401 인데 문서엔 공개로 보인다**(프론트가 토큰을
 * 안 보내게 유도됨). 그 반대(문서만 인증)도 마찬가지로 오해를 부른다.
 * 컨트롤러/핸들러의 __guards__ 메타데이터를 직접 읽어 판정한다. 읽기 전용.
 */
import * as fs from 'fs';
import * as path from 'path';
const DIST = path.join(__dirname, '..', '..', 'dist', 'src');
/* eslint-disable @typescript-eslint/no-var-requires */
require(path.join(DIST, 'config', 'load-env'));
const { NestFactory } = require('@nestjs/core');
const { DiscoveryService, MetadataScanner } = require('@nestjs/core');
const { AppModule } = require(path.join(DIST, 'app.module'));

const spec = JSON.parse(fs.readFileSync('/tmp/swagger.json', 'utf8'));
const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD', 'SEARCH'];

const guardNames = (t: any): string[] =>
  (Reflect.getMetadata('__guards__', t) ?? []).map((g: any) => g?.name ?? g?.constructor?.name ?? String(g));

async function main() {
  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  await app.init();
  const discovery = app.get(DiscoveryService);
  const scanner = new MetadataScanner();

  const out: any[] = [];
  for (const w of discovery.getControllers()) {
    const inst = w.instance;
    if (!inst) continue;
    const cls = inst.constructor;
    const cPath = Reflect.getMetadata('path', cls) ?? '';
    const cGuards = guardNames(cls);
    for (const key of scanner.getAllMethodNames(Object.getPrototypeOf(inst))) {
      const h = inst[key];
      const mPath = Reflect.getMetadata('path', h);
      if (mPath === undefined) continue;
      const method = METHODS[Reflect.getMetadata('method', h)] ?? '?';
      const hGuards = guardNames(h);
      const full = ('/api/v1/' + [cPath, mPath].filter((s) => s && s !== '/').join('/')).replace(/\/+/g, '/');
      const specPath = full.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
      const op = spec.paths[specPath]?.[method.toLowerCase()];
      const guards = [...cGuards, ...hGuards];
      out.push({
        controller: cls.name, method, path: full,
        guards,
        runtimeAuth: guards.some((g) => /Jwt|Auth/.test(g)),
        optionalAuth: guards.some((g) => /Optional/i.test(g)),
        specAuth: !!op?.security?.length,
        inSpec: !!op,
      });
    }
  }
  fs.writeFileSync('/tmp/guard-vs-spec.json', JSON.stringify(out, null, 2));
  const mismatch = out.filter((r) => r.inSpec && r.runtimeAuth !== r.specAuth);
  console.log(`핸들러 ${out.length}개 · 스펙매칭 ${out.filter((r) => r.inSpec).length}개 · 인증 불일치 ${mismatch.length}건`);
  for (const m of mismatch)
    console.log(`  ${m.method.padEnd(6)} ${m.path.padEnd(46)} 런타임=${m.runtimeAuth ? '가드있음' : '없음'} 문서=${m.specAuth ? '인증' : '공개'}  guards=[${m.guards.join(',')}]`);
  await app.close(); process.exit(0);
}
void main();
