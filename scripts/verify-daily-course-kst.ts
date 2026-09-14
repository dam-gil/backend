/**
 * dayNumber KST 계산 경계값 검증 — 순수 함수라 DB·서버 없이 돈다.
 *
 * 고친 버그: trips.startDate(date, UTC 자정으로 읽힘 = KST 날짜 의미)와 trip_items.capturedAt
 * (timestamp, 실제 UTC 시각)을 밀리초로 빼서 KST 09:00 이전 촬영이 전날로 밀렸다.
 * 여기 케이스들이 그 경계를 고정한다 — 회귀하면 바로 잡힌다.
 *
 * 사용법: npm run daily-course:verify
 */
import { computeDayNumber } from '../src/modules/trips/daily-course.service';

type Case = { label: string; capturedAtIso: string; expected: number };

// 여행 시작일 2026-08-23 (KST 날짜). @db.Date 라 Prisma 는 UTC 자정으로 읽는다.
const START_DATE = new Date('2026-08-23T00:00:00.000Z');

const CASES: Case[] = [
  // ── trip 28(속초) 실제 값 ──────────────────────────────────────────
  { label: 'KST 08-23 11:20 터미널', capturedAtIso: '2026-08-23T02:20:00.000Z', expected: 1 },
  { label: 'KST 08-23 18:40 영금정', capturedAtIso: '2026-08-23T09:40:00.000Z', expected: 1 },
  { label: 'KST 08-23 20:15 숙소', capturedAtIso: '2026-08-23T11:15:00.000Z', expected: 1 },
  // ↓ 이 둘이 버그의 실제 피해자였다(예전 계산은 1일차로 밀었다)
  { label: 'KST 08-24 08:40 해수욕장', capturedAtIso: '2026-08-23T23:40:00.000Z', expected: 2 },
  { label: 'KST 08-24 08:45 해수욕장', capturedAtIso: '2026-08-23T23:45:00.000Z', expected: 2 },
  { label: 'KST 08-24 10:30 워터피아', capturedAtIso: '2026-08-24T01:30:00.000Z', expected: 2 },
  { label: 'KST 08-24 16:10 귀갓길', capturedAtIso: '2026-08-24T07:10:00.000Z', expected: 2 },

  // ── 자정 경계 ────────────────────────────────────────────────────
  { label: 'KST 08-23 23:59 (자정 직전)', capturedAtIso: '2026-08-23T14:59:00.000Z', expected: 1 },
  { label: 'KST 08-24 00:00 (자정 정각)', capturedAtIso: '2026-08-23T15:00:00.000Z', expected: 2 },
  { label: 'KST 08-24 00:01 (자정 직후)', capturedAtIso: '2026-08-23T15:01:00.000Z', expected: 2 },
  { label: 'KST 08-23 00:00 (시작일 자정)', capturedAtIso: '2026-08-22T15:00:00.000Z', expected: 1 },

  // ── 클램프(시작일 이전 촬영) ──────────────────────────────────────
  { label: 'KST 08-22 10:00 (하루 전)', capturedAtIso: '2026-08-22T01:00:00.000Z', expected: 1 },
  { label: 'KST 08-20 10:00 (사흘 전)', capturedAtIso: '2026-08-20T01:00:00.000Z', expected: 1 },

  // ── 여러 날 ─────────────────────────────────────────────────────
  { label: 'KST 08-26 09:00 (4일차)', capturedAtIso: '2026-08-26T00:00:00.000Z', expected: 4 },
  { label: 'KST 09-01 12:00 (10일차)', capturedAtIso: '2026-09-01T03:00:00.000Z', expected: 10 },
];

function main() {
  let failed = 0;
  console.log(`startDate = ${START_DATE.toISOString()} (KST 2026-08-23)\n`);
  for (const c of CASES) {
    const actual = computeDayNumber(new Date(c.capturedAtIso), START_DATE);
    const ok = actual === c.expected;
    if (!ok) failed += 1;
    console.log(`  ${ok ? 'OK' : '!!'} ${c.label.padEnd(30)} ${c.capturedAtIso} → ${actual}일차 (기대 ${c.expected})`);
  }
  console.log(`\n[daily-course:verify] cases=${CASES.length} passed=${CASES.length - failed} failed=${failed}`);
  if (failed) process.exitCode = 1;
}

main();
