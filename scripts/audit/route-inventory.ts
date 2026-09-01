/**
 * 전체 라우트 인벤토리 — Nest 라우터에 **실제 등록된** 라우트를 덤프하고 Swagger 스펙과 대조한다.
 *
 * 컨트롤러 소스 grep 이 아니라 부팅된 앱의 Express 라우터 스택을 읽는다(데코레이터를 놓치거나
 * 조건부 등록을 오판하지 않으려고). Swagger 는 반드시 빌드 산출물 기준(가이드 §6-4).
 * 읽기 전용 — 어떤 엔드포인트도 호출하지 않는다.
 */
import * as fs from 'fs';
import * as path from 'path';

const DIST = path.join(__dirname, '..', '..', 'dist', 'src');
/* eslint-disable @typescript-eslint/no-var-requires */
require(path.join(DIST, 'config', 'load-env'));
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require(path.join(DIST, 'app.module'));

const spec = JSON.parse(fs.readFileSync(process.argv[2] ?? '/tmp/swagger.json', 'utf8'));

/** path 앞의 도메인 세그먼트로 트랙을 가른다(컨트롤러 파일명이 아니라 실제 URL 기준). */
function track(p: string): string {
  const s = p.replace(/^\/api\/v1\//, '').split('/')[0];
  const map: Record<string, string> = {
    auth: '인증', users: '마이페이지', me: '마이페이지', trips: '여행기록',
    media: '미디어', map: '지도', places: '장소', saves: '찜', search: '검색',
    festivals: '축제', regions: '지역', recommend: 'AI추천', behaviors: 'AI추천',
    comments: '소셜', feedback: '설정', docs: '설정', health: '운영', admin: '운영',
  };
  return map[s] ?? s;
}

async function main() {
  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  await app.init();

  const server = app.getHttpAdapter().getInstance();
  const stack = server?._router?.stack ?? server?.router?.stack ?? [];
  const routes: { method: string; path: string }[] = [];
  for (const layer of stack) {
    if (!layer.route) continue;
    for (const m of Object.keys(layer.route.methods)) {
      if (m === '_all') continue;
      routes.push({ method: m.toUpperCase(), path: layer.route.path });
    }
  }
  routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

  // Swagger 는 :param 대신 {param} 을 쓴다 — 대조하려면 정규화 필요.
  const norm = (p: string) => p.replace(/:([A-Za-z0-9_]+)/g, '{$1}').replace(/\/$/, '');
  const specKey = (p: string) => Object.keys(spec.paths).find((k) => k.replace(/\/$/, '') === norm(p));

  const rows = routes.map((r) => {
    const key = specKey(r.path);
    const op = key ? spec.paths[key]?.[r.method.toLowerCase()] : undefined;
    const ok200 = op?.responses?.['200'] ?? op?.responses?.['201'];
    const resSchema = ok200?.content?.['application/json']?.schema;
    const hasRes = !!(resSchema?.$ref || resSchema?.items?.$ref || resSchema?.properties);
    const hasReq =
      r.method === 'GET' || r.method === 'DELETE'
        ? (op?.parameters?.length ?? 0) > 0
        : !!op?.requestBody?.content?.['application/json']?.schema;
    // 인증: Swagger security 또는 전역 가드가 아니라 라우트 단위 선언 기준
    const auth = !!op?.security?.length;
    return {
      track: track(r.path), method: r.method, path: r.path,
      exposed: !!op, auth, hasReq, hasRes,
      summary: op?.summary ?? '',
      // 파라미터/바디가 애초에 없는 라우트는 "문서화 불필요"로 구분한다
      needsReq: r.method === 'POST' || r.method === 'PUT' || r.method === 'PATCH' || /[:{]/.test(r.path),
    };
  });

  fs.writeFileSync('/tmp/route-inventory.json', JSON.stringify(rows, null, 2));
  console.log(`라우트 ${rows.length}개 / Swagger paths ${Object.keys(spec.paths).length}개`);
  await app.close();
  process.exit(0);
}
void main();
