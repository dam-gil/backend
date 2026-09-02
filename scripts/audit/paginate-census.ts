/**
 * 페이지네이션 전수조사 — 목록을 돌려주는 모든 엔드포인트를 훑는다.
 * 요청 파라미터명과 응답 필드를 스펙에서 뽑고, 방식별로 분류만 한다(읽기 전용).
 */
import * as fs from 'fs';
const spec = JSON.parse(fs.readFileSync('/tmp/swagger.json', 'utf8'));
const S = spec.components.schemas;

const REQ = ['page', 'pageSize', 'limit', 'offset', 'rows', 'cursor', 'size'];
const RES = ['items', 'results', 'total', 'totalCount', 'hasNext', 'page', 'pageSize', 'limit', 'offset', 'count', 'totalPages'];

function resFields(schema: any): string[] {
  if (!schema) return [];
  if (schema.type === 'array') return ['(배열 그대로)'];
  const ref = schema.$ref?.split('/').pop();
  if (!ref || !S[ref]) return [];
  return Object.keys(S[ref].properties ?? {}).filter((k) => RES.includes(k));
}

type Row = { route: string; reqParams: string[]; resDto: string; resFields: string[]; kind: string };
const rows: Row[] = [];

for (const [p, ops] of Object.entries<any>(spec.paths)) {
  for (const [m, op] of Object.entries<any>(ops)) {
    const ok = op.responses?.['200'] ?? op.responses?.['201'];
    const schema = ok?.content?.['application/json']?.schema;
    const rf = resFields(schema);
    const reqP = (op.parameters ?? []).map((x: any) => x.name).filter((n: string) => REQ.includes(n));
    const isList = rf.includes('items') || rf.includes('results') || rf[0] === '(배열 그대로)' || reqP.length > 0;
    if (!isList) continue;

    const ref = schema?.$ref?.split('/').pop() ?? (schema?.type === 'array' ? `[${schema.items?.$ref?.split('/').pop()}]` : '-');
    // 방식 분류 — 요청 파라미터 조합 기준(응답은 따로 본다)
    const has = (n: string) => reqP.includes(n);
    const kind = has('page') && has('pageSize') ? 'A. page+pageSize'
      : has('page') && has('limit') ? 'B. page+limit'
      : has('limit') && has('offset') ? 'C. limit+offset'
      : has('rows') && has('page') ? 'D. rows+page(+pageSize)'
      : has('rows') ? 'E. rows(TourAPI 프록시)'
      : has('limit') ? 'F. limit 단독'
      : reqP.length === 0 ? 'G. 페이징 없음'
      : 'H. 기타';
    rows.push({ route: `${m.toUpperCase()} ${p.replace('/api/v1', '')}`, reqParams: reqP, resDto: ref, resFields: rf, kind });
  }
}

rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.route.localeCompare(b.route));
let cur = '';
for (const r of rows) {
  if (r.kind !== cur) { cur = r.kind; console.log(`\n══ ${cur} ══`); }
  console.log(`  ${r.route}`);
  console.log(`     요청: ${r.reqParams.join(', ') || '(없음)'}`);
  console.log(`     응답: ${r.resDto}  →  ${r.resFields.join(', ') || '(페이징 필드 없음)'}`);
}
fs.writeFileSync('/tmp/paginate-census.json', JSON.stringify(rows, null, 2));
console.log(`\n총 ${rows.length}개 라우트`);
