/**
 * 지도(MAP) 트랙 7개 라우트의 OpenAPI 조각을 docs/api/map-openapi.json 으로 추출한다.
 *
 * 핸드오프 문서에서 요청·응답 계약을 대조할 때 쓰는 스냅샷이라 **가공하지 않고** 스펙 원문을
 * 그대로 잘라낸다(참조 스키마는 재귀적으로 따라가 전부 포함).
 *
 * ⚠️ 입력 스펙은 반드시 빌드 산출물에서 뽑은 것이어야 한다 — `npm run swagger:dump` 참고
 * (ts-node 로 뽑으면 CLI 플러그인이 안 돌아 쿼리 파라미터가 통째로 빠진다. 가이드 §6-4).
 *
 * 사용: npm run swagger:dump && npx ts-node scripts/audit/extract-map-spec.ts
 */
import * as fs from 'fs';
import * as path from 'path';

const MAP_ROUTES = [
  '/api/v1/map/saved-markers',
  '/api/v1/map/search',
  '/api/v1/map/places',
  '/api/v1/map/places/{placeId}',
  '/api/v1/map/places/{placeId}/diaries',
  '/api/v1/map/directions',
  '/api/v1/map/directions/navigate',
];

const specPath = process.argv[2] ?? '/tmp/swagger.json';
const outPath = process.argv[3] ?? path.join(__dirname, '..', '..', 'docs', 'api', 'map-openapi.json');
const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));

const needed = new Set<string>();
function collectRefs(node: unknown): void {
  if (!node || typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  if (typeof o.$ref === 'string') needed.add(o.$ref.split('/').pop()!);
  for (const v of Object.values(o)) collectRefs(v);
}

const paths: Record<string, unknown> = {};
for (const route of MAP_ROUTES) {
  if (!spec.paths[route]) throw new Error(`스펙에 없는 라우트: ${route} — 라우팅이 바뀌었는지 확인할 것`);
  paths[route] = spec.paths[route];
  collectRefs(spec.paths[route]);
}
// $ref 가 다른 스키마를 또 참조하므로 더 늘지 않을 때까지 반복한다.
for (let prev = -1; prev !== needed.size; ) {
  prev = needed.size;
  for (const name of [...needed]) collectRefs(spec.components?.schemas?.[name]);
}

const schemas: Record<string, unknown> = {};
for (const name of [...needed].sort()) {
  if (spec.components?.schemas?.[name]) schemas[name] = spec.components.schemas[name];
}

fs.writeFileSync(outPath, JSON.stringify({ paths, components: { schemas } }, null, 2) + '\n');
console.log(`${outPath} — 라우트 ${MAP_ROUTES.length}개 / 스키마 ${Object.keys(schemas).length}개`);
