/**
 * AI-DATA-004 ②④ — 서로 다른 외부 데이터 소스 간 동일 장소 판정 + 변경 감지 해시.
 *
 * 순수함수만(place-normalizer.ts 와 동일 설계 원칙 — DB/네트워크 접근 없음). 장소명·도로명주소·
 * 지번주소·전화번호·좌표 거리 다섯 신호를 조합해 0~1 점수를 낸다. 신호가 아예 없는 쪽(예: 전화번호가
 * 한쪽에만 있거나 둘 다 없음)은 tag-rules.ts 의 기존 관례(cosineSim 등)를 따라 0.5 중립으로 두고,
 * 있는데 다르면만 감점한다 — "신호 없음"과 "신호가 불일치함"을 구분해야 데이터가 성긴 TourAPI 쪽이
 * 부당하게 불리해지지 않는다.
 */
import { haversineKm } from '../recommend/course-router';
import * as crypto from 'crypto';

export interface MatchCandidate {
  title: string;
  addr1?: string | null; // 도로명주소
  jibunAddr?: string | null; // 지번주소
  phone?: string | null;
  lat?: number | null;
  lng?: number | null;
}

// 이 이상이면 사람 검토 없이 바로 같은 장소로 연결(AUTO_MATCHED)
export const AUTO_MATCH_THRESHOLD = 0.82;
// 이 이상 AUTO_MATCH_THRESHOLD 미만이면 후보로는 유력하지만 확신은 못 함 → 검토 대기열(NEEDS_REVIEW)
export const REVIEW_THRESHOLD = 0.55;
// 이 반경 밖 장소는 애초에 후보로도 안 봄(사전 필터 — 전국 places 를 다 스코어링하지 않기 위함)
export const CANDIDATE_RADIUS_KM = 0.3;

function normalizeName(raw: string): string {
  // 공백·중점·괄호 및 흔한 지점/체인 접미(점/지점/호점)는 유지하되 특수문자만 제거 — 과하게 벗기면
  // "첨성대"와 "첨성대주차장"처럼 실제로 다른 장소가 뭉개진다(courses.service.ts QA 버그1 교훈과 동일).
  return raw
    .toLowerCase()
    .replace(/[\s·・()［］\[\]{}"'.,]/g, '')
    .trim();
}

function bigrams(s: string): Set<string> {
  if (s.length < 2) return new Set(s ? [s] : []);
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

/** 문자 바이그램 자카드 유사도 — 형태소 분석기 없이 한글 부분일치를 값싸게 근사(0~1). */
function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function nameSimilarity(a: string, b: string): number {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  if (!na || !nb) return 0.5; // 이름은 필수값에 가까워 보통 이 분기는 안 탐(방어적 중립)
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.85; // 한쪽이 다른 쪽을 통째로 포함(체인 지점명 등)
  return jaccard(bigrams(na), bigrams(nb));
}

function normalizeAddr(raw: string): string {
  // 번지 앞뒤 공백, "지하"·"층" 등 상세동호수 표기 차이는 무시하고 큰 단위(시/구/동/번지)만 비교
  return raw
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/\(.*?\)/g, '')
    .trim();
}

/** 두 후보의 도로명·지번 주소를 각각 대조해 가장 잘 맞는 조합 하나만 채택(둘 중 하나만 있어도 비교 가능). */
function addressSimilarity(a: MatchCandidate, b: MatchCandidate): number {
  const pairs: [string | null | undefined, string | null | undefined][] = [
    [a.addr1, b.addr1],
    [a.jibunAddr, b.jibunAddr],
    [a.addr1, b.jibunAddr],
    [a.jibunAddr, b.addr1],
  ];
  let best = -1;
  for (const [x, y] of pairs) {
    if (!x || !y) continue;
    const nx = normalizeAddr(x);
    const ny = normalizeAddr(y);
    if (!nx || !ny) continue;
    const score = nx === ny ? 1 : nx.startsWith(ny) || ny.startsWith(nx) ? 0.7 : jaccard(bigrams(nx), bigrams(ny));
    if (score > best) best = score;
  }
  return best < 0 ? 0.5 : best; // 비교 가능한 주소 쌍이 하나도 없으면 중립
}

function normalizePhone(raw: string): string {
  return raw.replace(/[^0-9]/g, '');
}

function phoneSimilarity(a?: string | null, b?: string | null): number {
  if (!a || !b) return 0.5; // 전화번호는 원래도 결측이 흔함(특히 TourAPI 목록 응답) — 없다고 감점하지 않음
  const na = normalizePhone(a);
  const nb = normalizePhone(b);
  if (!na || !nb) return 0.5;
  return na === nb ? 1 : 0; // 전화번호는 부분일치를 신뢰하지 않음(지역번호만 같은 우연 일치가 잦음) — 있는데 다르면 확실한 반대신호
}

function distanceScore(a: MatchCandidate, b: MatchCandidate): { score: number; distanceKm: number | null } {
  if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return { score: 0.5, distanceKm: null };
  const km = haversineKm({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng });
  if (km <= 0.03) return { score: 1, distanceKm: km }; // 30m 이내 — 사실상 같은 건물
  if (km >= CANDIDATE_RADIUS_KM) return { score: 0, distanceKm: km };
  return { score: 1 - (km - 0.03) / (CANDIDATE_RADIUS_KM - 0.03), distanceKm: km };
}

const WEIGHTS = { name: 0.35, address: 0.25, phone: 0.15, distance: 0.25 };

export interface MatchResult {
  score: number;
  distanceKm: number | null;
  parts: Record<string, number>;
}

/** ② 크로스소스 동일장소 판정 — 다섯 신호 가중합. */
export function scorePlaceMatch(a: MatchCandidate, b: MatchCandidate): MatchResult {
  const { score: distScore, distanceKm } = distanceScore(a, b);
  const parts = {
    name: nameSimilarity(a.title, b.title),
    address: addressSimilarity(a, b),
    phone: phoneSimilarity(a.phone, b.phone),
    distance: distScore,
  };
  const score = WEIGHTS.name * parts.name + WEIGHTS.address * parts.address + WEIGHTS.phone * parts.phone + WEIGHTS.distance * parts.distance;
  return { score, distanceKm, parts };
}

/** ④ 재수집 시 실제 변경 여부를 필드별 비교 없이 한 번에 확인하기 위한 해시. */
export function computeContentHash(input: { title: string; addr1?: string | null; jibunAddr?: string | null; phone?: string | null; lat?: number | null; lng?: number | null }): string {
  const parts = [input.title, input.addr1 ?? '', input.jibunAddr ?? '', input.phone ?? '', input.lat?.toFixed(6) ?? '', input.lng?.toFixed(6) ?? ''];
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex');
}
