/**
 * AI-DATA-004 Place dedup scoring.
 *
 * Keeps the backend's weighted scoring (name/address/phone/distance) and adds
 * the false-positive guards tuned in damgil-data-prep v3:
 * - region prefix / generic branch suffix cleanup before name comparison
 * - numeric token conflict guard (e.g. 올레14코스 vs 올레14-1코스)
 * - distinct place-type suffix guard (e.g. 이중섭 거주지 vs 이중섭거리)
 * - common-suffix / identifying-prefix mismatch guard
 *
 * Exact phone match within 100m is treated as strong evidence and can override
 * those guards, matching the original v3 pipeline's intent.
 */

import { haversineKm } from '../recommend/course-router';
import * as crypto from 'crypto';

export interface MatchCandidate {
  title: string;
  addr1?: string | null;
  jibunAddr?: string | null;
  phone?: string | null;
  lat?: number | null;
  lng?: number | null;
}

export const AUTO_MATCH_THRESHOLD = 0.82;
export const REVIEW_THRESHOLD = 0.55;
export const CANDIDATE_RADIUS_KM = 0.3;

const STRONG_PHONE_MAX_DISTANCE_KM = 0.1;

const GENERIC_SUFFIXES = ['직영점', '총본점', '본점', '지점', '점'];

const DISTINCT_TYPE_SUFFIXES = [
  '박물관',
  '기념관',
  '전시관',
  '생가',
  '거주지',
  '거리',
  '공원',
  '해수욕장',
  '야영장',
  '캠핑장',
  '펜션',
  '게스트하우스',
  '출렁다리',
  '전망대',
  '휴게소',
];

const MIN_COMMON_SUFFIX_LENGTH = 3;
const MIN_PREFIX_SIMILARITY = 0.4;

function normalizeName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[()[\]{}·・,.'"\-_/\\]/g, '')
    .trim();
}

function normalizeAddr(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/\(.*?\)/g, '')
    .trim();
}

function normalizePhone(raw: string): string {
  return raw.replace(/[^0-9]/g, '');
}

function extractNumberTokens(name: string): string[] {
  return (name.match(/\d+/g) ?? []).sort();
}

function numberTokensConflict(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  if (a.length !== b.length) return true;
  return a.some((token, index) => token !== b[index]);
}

function stripGenericSuffix(name: string): string {
  for (const suffix of GENERIC_SUFFIXES) {
    if (name.length > suffix.length && name.endsWith(suffix)) {
      return name.slice(0, -suffix.length);
    }
  }
  return name;
}

function findTypeSuffix(name: string): string | null {
  for (const suffix of DISTINCT_TYPE_SUFFIXES) {
    if (name.endsWith(suffix)) return suffix;
  }
  return null;
}

function typeSuffixConflict(a: string, b: string): boolean {
  const suffixA = findTypeSuffix(a);
  const suffixB = findTypeSuffix(b);
  if (!suffixA || !suffixB) return false;
  return suffixA !== suffixB;
}

function levenshtein(a: string, b: string): number {
  const dp: number[][] = Array.from(
    { length: a.length + 1 },
    () => new Array(b.length + 1).fill(0),
  );

  for (let i = 0; i <= a.length; i += 1) dp[i][0] = i;
  for (let j = 0; j <= b.length; j += 1) dp[0][j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(
              dp[i - 1][j],
              dp[i][j - 1],
              dp[i - 1][j - 1],
            );
    }
  }

  return dp[a.length][b.length];
}

function levenshteinSimilarity(a: string, b: string): number {
  if (!a.length && !b.length) return 1;
  if (!a.length || !b.length) return 0;

  const distance = levenshtein(a, b);
  return 1 - distance / Math.max(a.length, b.length);
}

function commonSuffixLength(a: string, b: string): number {
  let index = 0;
  while (
    index < a.length &&
    index < b.length &&
    a[a.length - 1 - index] === b[b.length - 1 - index]
  ) {
    index += 1;
  }
  return index;
}

function prefixTooDifferent(a: string, b: string): boolean {
  const suffixLength = commonSuffixLength(a, b);
  if (suffixLength < MIN_COMMON_SUFFIX_LENGTH) return false;

  const prefixA = a.slice(0, a.length - suffixLength);
  const prefixB = b.slice(0, b.length - suffixLength);

  if (prefixA.length < 2 || prefixB.length < 2) return false;

  return levenshteinSimilarity(prefixA, prefixB) < MIN_PREFIX_SIMILARITY;
}

function administrativeTokensFromAddress(
  ...addresses: Array<string | null | undefined>
): string[] {
  const tokens = new Set<string>();

  const suffixes = [
    '특별자치도',
    '특별자치시',
    '광역시',
    '특별시',
    '자치시',
    '자치구',
    '도',
    '시',
    '군',
    '구',
  ];

  for (const raw of addresses) {
    if (!raw) continue;

    for (const token of raw.split(/\s+/).filter(Boolean).slice(0, 4)) {
      const normalized = normalizeName(token);
      if (!normalized) continue;

      for (const suffix of suffixes) {
        if (!normalized.endsWith(suffix)) continue;

        tokens.add(normalized);

        const stem = normalized.slice(0, -suffix.length);
        if (stem.length >= 2) tokens.add(stem);
        break;
      }
    }
  }

  return [...tokens].sort((a, b) => b.length - a.length);
}

function stripRegionPrefix(name: string, regionTokens: string[]): string {
  for (const token of regionTokens) {
    if (token && name.length > token.length && name.startsWith(token)) {
      return name.slice(token.length);
    }
  }
  return name;
}

function buildCoreName(candidate: MatchCandidate): string {
  const normalized = normalizeName(candidate.title);
  const regionTokens = administrativeTokensFromAddress(
    candidate.addr1,
    candidate.jibunAddr,
  );

  const withoutRegion = stripRegionPrefix(normalized, regionTokens);
  const withoutGenericSuffix = stripGenericSuffix(withoutRegion);

  return withoutGenericSuffix.length >= 2
    ? withoutGenericSuffix
    : normalized;
}

function bigrams(value: string): Set<string> {
  if (value.length < 2) return new Set(value ? [value] : []);

  const result = new Set<string>();
  for (let i = 0; i < value.length - 1; i += 1) {
    result.add(value.slice(i, i + 2));
  }
  return result;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  if (!a.size || !b.size) return 0;

  let intersection = 0;
  for (const value of a) {
    if (b.has(value)) intersection += 1;
  }

  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function nameSimilarity(a: MatchCandidate, b: MatchCandidate): number {
  const coreA = buildCoreName(a);
  const coreB = buildCoreName(b);

  if (!coreA || !coreB) return 0.5;
  if (coreA === coreB) return 1;
  if (coreA.includes(coreB) || coreB.includes(coreA)) return 0.85;

  return jaccard(bigrams(coreA), bigrams(coreB));
}

function addressSimilarity(a: MatchCandidate, b: MatchCandidate): number {
  const pairs: [string | null | undefined, string | null | undefined][] = [
    [a.addr1, b.addr1],
    [a.jibunAddr, b.jibunAddr],
    [a.addr1, b.jibunAddr],
    [a.jibunAddr, b.addr1],
  ];

  let best = -1;

  for (const [left, right] of pairs) {
    if (!left || !right) continue;

    const normalizedLeft = normalizeAddr(left);
    const normalizedRight = normalizeAddr(right);
    if (!normalizedLeft || !normalizedRight) continue;

    const score =
      normalizedLeft === normalizedRight
        ? 1
        : normalizedLeft.startsWith(normalizedRight) ||
            normalizedRight.startsWith(normalizedLeft)
          ? 0.7
          : jaccard(
              bigrams(normalizedLeft),
              bigrams(normalizedRight),
            );

    if (score > best) best = score;
  }

  return best < 0 ? 0.5 : best;
}

function phoneSimilarity(
  a?: string | null,
  b?: string | null,
): number {
  if (!a || !b) return 0.5;

  const normalizedA = normalizePhone(a);
  const normalizedB = normalizePhone(b);

  if (!normalizedA || !normalizedB) return 0.5;
  return normalizedA === normalizedB ? 1 : 0;
}

function exactPhoneMatch(a: MatchCandidate, b: MatchCandidate): boolean {
  if (!a.phone || !b.phone) return false;

  const phoneA = normalizePhone(a.phone);
  const phoneB = normalizePhone(b.phone);

  return Boolean(phoneA && phoneB && phoneA === phoneB);
}

function distanceScore(
  a: MatchCandidate,
  b: MatchCandidate,
): { score: number; distanceKm: number | null } {
  if (
    a.lat == null ||
    a.lng == null ||
    b.lat == null ||
    b.lng == null
  ) {
    return { score: 0.5, distanceKm: null };
  }

  const km = haversineKm(
    { lat: a.lat, lng: a.lng },
    { lat: b.lat, lng: b.lng },
  );

  if (km <= 0.03) return { score: 1, distanceKm: km };
  if (km >= CANDIDATE_RADIUS_KM) {
    return { score: 0, distanceKm: km };
  }

  return {
    score:
      1 -
      (km - 0.03) /
        (CANDIDATE_RADIUS_KM - 0.03),
    distanceKm: km,
  };
}

const WEIGHTS = {
  name: 0.35,
  address: 0.25,
  phone: 0.15,
  distance: 0.25,
};

export type MatchBlockedReason =
  | 'NUMBER_TOKEN_CONFLICT'
  | 'TYPE_SUFFIX_CONFLICT'
  | 'IDENTIFYING_PREFIX_CONFLICT';

export interface MatchResult {
  score: number;
  distanceKm: number | null;
  parts: Record<string, number>;
  blockedReason?: MatchBlockedReason;
}

export function scorePlaceMatch(
  a: MatchCandidate,
  b: MatchCandidate,
): MatchResult {
  const { score: distScore, distanceKm } = distanceScore(a, b);

  const coreA = buildCoreName(a);
  const coreB = buildCoreName(b);

  const strongPhoneMatch =
    exactPhoneMatch(a, b) &&
    distanceKm != null &&
    distanceKm <= STRONG_PHONE_MAX_DISTANCE_KM;

  if (!strongPhoneMatch) {
    if (
      numberTokensConflict(
        extractNumberTokens(coreA),
        extractNumberTokens(coreB),
      )
    ) {
      return {
        score: 0,
        distanceKm,
        parts: {
          name: 0,
          address: 0,
          phone: phoneSimilarity(a.phone, b.phone),
          distance: distScore,
        },
        blockedReason: 'NUMBER_TOKEN_CONFLICT',
      };
    }

    if (typeSuffixConflict(coreA, coreB)) {
      return {
        score: 0,
        distanceKm,
        parts: {
          name: 0,
          address: 0,
          phone: phoneSimilarity(a.phone, b.phone),
          distance: distScore,
        },
        blockedReason: 'TYPE_SUFFIX_CONFLICT',
      };
    }

    if (prefixTooDifferent(coreA, coreB)) {
      return {
        score: 0,
        distanceKm,
        parts: {
          name: 0,
          address: 0,
          phone: phoneSimilarity(a.phone, b.phone),
          distance: distScore,
        },
        blockedReason: 'IDENTIFYING_PREFIX_CONFLICT',
      };
    }
  }

  const parts = {
    name: nameSimilarity(a, b),
    address: addressSimilarity(a, b),
    phone: phoneSimilarity(a.phone, b.phone),
    distance: distScore,
  };

  const weightedScore =
    WEIGHTS.name * parts.name +
    WEIGHTS.address * parts.address +
    WEIGHTS.phone * parts.phone +
    WEIGHTS.distance * parts.distance;

  // Original v3 treated an exact phone match within the dedup check radius
  // as STRONG. Preserve that intent without allowing a distant same-number
  // business to auto-merge.
  const score = strongPhoneMatch
    ? Math.max(weightedScore, 0.9)
    : weightedScore;

  return { score, distanceKm, parts };
}

export function computeContentHash(input: {
  title: string;
  addr1?: string | null;
  jibunAddr?: string | null;
  phone?: string | null;
  lat?: number | null;
  lng?: number | null;
}): string {
  const parts = [
    input.title,
    input.addr1 ?? '',
    input.jibunAddr ?? '',
    input.phone ?? '',
    input.lat?.toFixed(6) ?? '',
    input.lng?.toFixed(6) ?? '',
  ];

  return crypto
    .createHash('sha1')
    .update(parts.join('|'))
    .digest('hex');
}