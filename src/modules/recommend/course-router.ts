/**
 * B9 코스 생성 — Stage 4 동선. 결정 O: 완전 TSP 대신 Nearest-Neighbor greedy + 2-opt 1회.
 * 거리는 Haversine 직선거리(실이동시간 라우팅은 이번 범위 아님).
 */

import { RADIUS_KM, Transport, TWO_OPT_TIME_BUDGET_MS } from './course.config';

export interface RoutePoint {
  contentId: string;
  lat: number;
  lng: number;
  pinned?: boolean;
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function distMatrix(points: RoutePoint[]): number[][] {
  return points.map((p, i) => points.map((q, j) => (i === j ? 0 : haversineKm(p, q))));
}

function tourLength(order: number[], d: number[][]): number {
  let total = 0;
  for (let i = 0; i < order.length - 1; i++) total += d[order[i]][order[i + 1]];
  return total;
}

/** 앵커(시작점+필수장소) 기준 반경 밖 후보 제거. 앵커가 없으면 전부 통과. */
export function filterByRadius(anchors: RoutePoint[], candidates: RoutePoint[], transport: Transport): RoutePoint[] {
  if (!anchors.length) return candidates;
  const limit = RADIUS_KM[transport].betweenPlaces;
  return candidates.filter((c) => anchors.some((a) => haversineKm(a, c) <= limit));
}

/** Nearest-Neighbor greedy — startIdx 에서 출발해 매번 가장 가까운 미방문 노드로 이동. */
export function nnGreedyOrder(points: RoutePoint[], startIdx = 0): number[] {
  const n = points.length;
  if (n <= 1) return points.map((_, i) => i);
  const d = distMatrix(points);
  const visited = new Array(n).fill(false);
  const order = [startIdx];
  visited[startIdx] = true;
  for (let k = 1; k < n; k++) {
    const last = order[order.length - 1];
    let best = -1;
    let bestDist = Infinity;
    for (let j = 0; j < n; j++) {
      if (!visited[j] && d[last][j] < bestDist) {
        bestDist = d[last][j];
        best = j;
      }
    }
    order.push(best);
    visited[best] = true;
  }
  return order;
}

/**
 * 2-opt 1회 패스 — 교차 구간을 뒤집어 개선되면 즉시 반영하며 전체를 한 바퀴만 훑는다(완전 수렴 X, 결정 O).
 * 시작 노드(index 0, 앵커)는 고정.
 *
 * AI-SRV-004: O(n³)(중첩 반복 + tourLength 재계산) 라 입력 상한(CreateCourseDto, n≤25 실측)으로 이미
 * 안전하지만, 나중에 그 캡이 느슨해져도 무한정 안 돌게 경과시간 안전망을 둔다 — 동기 루프라 외부에서
 * 못 끊으므로(워커스레드 등은 이 규모엔 과설계) 루프 안에서 직접 예산을 재고, 초과 시 그 시점까지의
 * best-so-far(cur)를 그대로 반환한다. 매 반복마다 Date.now() 를 부르면 정상 규모(n≤25)에서도 낭비라
 * 200회에 한 번만 확인.
 */
export function twoOptOnce(order: number[], points: RoutePoint[], budgetMs: number = TWO_OPT_TIME_BUDGET_MS): number[] {
  const d = distMatrix(points);
  let cur = order.slice();
  const n = cur.length;
  const deadline = Date.now() + budgetMs;
  let checks = 0;
  outer: for (let i = 1; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      if (++checks % 200 === 0 && Date.now() > deadline) break outer;
      const candidate = [...cur.slice(0, i), ...cur.slice(i, j + 1).reverse(), ...cur.slice(j + 1)];
      if (tourLength(candidate, d) < tourLength(cur, d)) cur = candidate;
    }
  }
  return cur;
}

/** 반경 필터 → NN greedy → 2-opt 1회. anchors 는 points 맨 앞에 이미 포함돼 있어야 함(시작점 고정). */
export function routeOrder(points: RoutePoint[]): RoutePoint[] {
  if (points.length <= 2) return points;
  const order = twoOptOnce(nnGreedyOrder(points, 0), points);
  return order.map((i) => points[i]);
}

/**
 * days>1 이면 누적 이동거리가 하루 예산(perDay)을 넘거나 하루 목표 개수(남은 후보/남은 일수,
 * 매 컷마다 재계산)에 도달할 때마다 다음 날로 끊는다(완전 최적 분할 아님, 결정 O).
 *
 * 목표 개수 조건 없이 거리만 보면 총 컷 횟수가 days-1로 고정돼 있어서, 경로 앞쪽에 먼 지점이
 * 몰려 있으면 이른 날짜들이 몇 곳 만에 컷을 다 써버리고 마지막 날이 나머지를 전부 떠안는
 * 불균형이 생긴다(예: 3일 요청에 2/2/11로 갈린 사례, 2026-07-28 발견).
 * 반대로 목표 개수만 보면 정말 멀어서 하루에 못 묶는 구간도 억지로 묶인다 — 그래서 거리 컷은
 * 그 날이 목표치의 최소 60% 이상을 채운 뒤에만 허용해 "텅 빈 날"을 방지한다.
 */
export function splitIntoDays(routed: RoutePoint[], days: number, transport: Transport): RoutePoint[][] {
  if (days <= 1 || routed.length <= 1) return [routed];
  const perDayLimit = RADIUS_KM[transport].perDay;
  const n = routed.length;
  const result: RoutePoint[][] = [];
  let current: RoutePoint[] = [];
  let currentDist = 0;
  let placed = 0; // 이미 확정된 이전 날짜들의 누적 개수

  for (const point of routed) {
    if (!current.length) {
      current.push(point);
      continue;
    }
    const legDist = haversineKm(current[current.length - 1], point);
    const daysLeft = days - result.length; // 오늘 포함 남은 일수
    const target = Math.ceil((n - placed) / daysLeft); // 오늘 포함 남은 후보를 남은 일수로 균등분배한 목표치
    const minBeforeDistanceCut = Math.max(1, Math.ceil(target * 0.6));
    const overBudget = currentDist + legDist > perDayLimit && current.length >= minBeforeDistanceCut;
    const overCount = current.length >= target;
    if ((overBudget || overCount) && result.length < days - 1) {
      placed += current.length;
      result.push(current);
      current = [point];
      currentDist = 0;
    } else {
      current.push(point);
      currentDist += legDist;
    }
  }
  if (current.length) result.push(current);
  return result;
}
