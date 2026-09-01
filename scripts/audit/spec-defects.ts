/**
 * Swagger 스펙 결함 스캔 — $ref:Object / 타입 없음 / 빈 스키마 / enum 누락 등.
 * 빌드 산출물로 뽑은 스펙만 입력으로 받는다(가이드 §6-4). 읽기 전용.
 */
import * as fs from 'fs';
const spec = JSON.parse(fs.readFileSync('/tmp/swagger.json', 'utf8'));
const S = spec.components?.schemas ?? {};
type D = { where: string; kind: string; detail: string };
const defects: D[] = [];

/** `$ref: Object` 는 플러그인이 유니온/any 를 추론 못 했을 때 나오는 무의미한 스키마다. */
const isJunkRef = (s: any) => s?.$ref === '#/components/schemas/Object';
const isBare = (s: any) => s && !s.$ref && !s.type && !s.enum && !s.allOf && !s.oneOf && !s.anyOf;
/**
 * `{type:'object'}` — 속성이 하나도 없는 빈 오브젝트. 플러그인이 반환 타입을 추론하지 못했을 때
 * 내놓는 fallback 이고, 클라이언트 입장에선 스키마가 없는 것과 완전히 같다.
 * `type` 이 있어서 isBare 로는 안 걸리므로 별도로 잡는다.
 */
const isEmptyObject = (s: any) =>
  s?.type === 'object' && !s.$ref && !s.properties && !s.additionalProperties && !s.allOf && !s.oneOf;

for (const [p, ops] of Object.entries<any>(spec.paths)) {
  for (const [m, op] of Object.entries<any>(ops)) {
    const at = `${m.toUpperCase()} ${p}`;
    for (const prm of op.parameters ?? []) {
      if (isJunkRef(prm.schema)) defects.push({ where: at, kind: '$ref:Object(파라미터)', detail: prm.name });
      else if (isBare(prm.schema)) defects.push({ where: at, kind: '타입없음(파라미터)', detail: prm.name });
      if (!prm.description) defects.push({ where: at, kind: '설명없음(파라미터)', detail: prm.name });
    }
    const rb = op.requestBody?.content?.['application/json']?.schema;
    if (rb && (isBare(rb) || isEmptyObject(rb))) defects.push({ where: at, kind: '요청바디 스키마 없음', detail: '-' });
    for (const [code, r] of Object.entries<any>(op.responses ?? {})) {
      const sc = r.content?.['application/json']?.schema;
      if (!r.content) defects.push({ where: at, kind: '응답 스키마 없음', detail: code });
      else if (isJunkRef(sc)) defects.push({ where: at, kind: '$ref:Object(응답)', detail: code });
      else if (isBare(sc)) defects.push({ where: at, kind: '응답 타입없음', detail: code });
      else if (isEmptyObject(sc)) defects.push({ where: at, kind: '응답 빈 object 스키마', detail: code });
    }
    if (!op.summary) defects.push({ where: at, kind: 'summary 없음', detail: '-' });
  }
}
for (const [n, s] of Object.entries<any>(S)) {
  for (const [k, v] of Object.entries<any>(s.properties ?? {})) {
    if (isJunkRef(v)) defects.push({ where: `schema ${n}`, kind: '$ref:Object(필드)', detail: k });
    else if (isBare(v)) defects.push({ where: `schema ${n}`, kind: '필드 타입없음', detail: k });
    else if (isEmptyObject(v)) defects.push({ where: `schema ${n}`, kind: '필드 빈 object 스키마', detail: k });
  }
  if (n === 'Object') defects.push({ where: 'components', kind: '쓰레기 스키마 Object 존재', detail: JSON.stringify(s).slice(0, 80) });
}
fs.writeFileSync('/tmp/spec-defects.json', JSON.stringify(defects, null, 2));
const byKind: Record<string, number> = {};
for (const d of defects) byKind[d.kind] = (byKind[d.kind] ?? 0) + 1;
console.log('결함 ' + defects.length + '건');
for (const [k, v] of Object.entries(byKind).sort((a, b) => b[1] - a[1])) console.log(`  ${String(v).padStart(4)}  ${k}`);
