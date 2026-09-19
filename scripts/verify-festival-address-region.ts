/**
 * 축제 주소 → regionId 매칭 규칙 검증 — 순수 함수라 DB·서버 없이 돈다.
 *
 * 케이스는 **운영 festivals 264건에서 실제로 나온 주소**와, 오검출이 날 수 있는 경계
 * (동명 시군구, 통합 시도, 시군구 없는 광역단체)로 골랐다. 이게 회귀하면 조용히 엉뚱한
 * 지역이 들어가므로(=필터가 틀린 결과를 뱉음) 여기서 잡는다.
 *
 * 사용법: npm run festival-region:verify
 */
import {
  buildRegionIndex,
  matchFestivalRegion,
  type RegionRow,
} from '../src/modules/regions/address-region';

/**
 * 운영 regions 테이블의 부분 사본(검증에 필요한 시도/시군구만).
 * 중요한 건 **동명 시군구를 일부러 여러 시도에 넣어둔 것** — 매칭이 시도를 먼저 확정하지 않으면
 * 여기서 바로 깨진다.
 */
const REGIONS: RegionRow[] = [
  // 시도 — 광역시는 canonical 이름이 축약형이다.
  { id: 'sido:1', level: 'sido', name: '서울', parentId: null },
  { id: 'sido:2', level: 'sido', name: '인천', parentId: null },
  { id: 'sido:5', level: 'sido', name: '광주', parentId: null },
  { id: 'sido:6', level: 'sido', name: '부산', parentId: null },
  { id: 'sido:8', level: 'sido', name: '세종특별자치시', parentId: null },
  { id: 'sido:31', level: 'sido', name: '경기도', parentId: null },
  { id: 'sido:32', level: 'sido', name: '강원특별자치도', parentId: null },
  { id: 'sido:34', level: 'sido', name: '충청남도', parentId: null },
  { id: 'sido:36', level: 'sido', name: '경상남도', parentId: null },
  { id: 'sido:38', level: 'sido', name: '전라남도', parentId: null },

  { id: 'sgg:1_1', level: 'sgg', name: '강남구', parentId: 'sido:1' },
  { id: 'sgg:1_24', level: 'sgg', name: '중구', parentId: 'sido:1' },
  { id: 'sgg:2_1', level: 'sgg', name: '강화군', parentId: 'sido:2' },
  { id: 'sgg:5_3', level: 'sgg', name: '동구', parentId: 'sido:5' },
  { id: 'sgg:5_4', level: 'sgg', name: '북구', parentId: 'sido:5' },
  { id: 'sgg:5_5', level: 'sgg', name: '서구', parentId: 'sido:5' },
  { id: 'sgg:6_1', level: 'sgg', name: '중구', parentId: 'sido:6' }, // 서울 중구와 동명
  { id: 'sgg:8_1', level: 'sgg', name: '세종특별자치시', parentId: 'sido:8' }, // 자기 이름 = 시군구 없음
  { id: 'sgg:31_5', level: 'sgg', name: '광주시', parentId: 'sido:31' }, // '광주'(시도)와 혼동 위험
  { id: 'sgg:32_1', level: 'sgg', name: '강릉시', parentId: 'sido:32' },
  { id: 'sgg:32_6', level: 'sgg', name: '고성군', parentId: 'sido:32' }, // 경남 고성군과 동명
  { id: 'sgg:34_1', level: 'sgg', name: '천안시', parentId: 'sido:34' },
  { id: 'sgg:36_3', level: 'sgg', name: '고성군', parentId: 'sido:36' }, // 강원 고성군과 동명
  { id: 'sgg:38_8', level: 'sgg', name: '목포시', parentId: 'sido:38' },
  { id: 'sgg:38_24', level: 'sgg', name: '화순군', parentId: 'sido:38' },
];

type Case = { label: string; address: string | null; expected: string | null };

const CASES: Case[] = [
  // ── 기본 매칭(광역시 축약형 정규화) ─────────────────────────────────
  { label: '서울특별시 → 축약형 시도', address: '서울특별시 강남구 테헤란로 1', expected: 'sgg:1_1' },
  { label: '강원특별자치도(표기 일치)', address: '강원특별자치도 강릉시 창해로 17', expected: 'sgg:32_1' },
  { label: '경기도(표기 일치)', address: '경기도 광주시 경안로 33', expected: 'sgg:31_5' },
  { label: '충남 → 충청남도', address: '충남 천안시 충절로 1', expected: 'sgg:34_1' },
  { label: '강원 → 강원특별자치도', address: '강원 강릉시 경강로 1', expected: 'sgg:32_1' },
  { label: '서울특별(절단 주소, 실존 1건)', address: '서울특별 중구 세종대로 110', expected: 'sgg:1_24' },
  { label: '인천(축약 표기)', address: '인천 강화군 강화읍', expected: 'sgg:2_1' },

  // ── 동명 시군구: 시도로 갈려야 한다 ─────────────────────────────────
  { label: '강원 고성군', address: '강원특별자치도 고성군 간성읍', expected: 'sgg:32_6' },
  { label: '경남 고성군', address: '경상남도 고성군 고성읍', expected: 'sgg:36_3' },
  { label: '서울 중구', address: '서울특별시 중구 세종대로 110', expected: 'sgg:1_24' },
  { label: '부산 중구', address: '부산광역시 중구 중앙대로 2', expected: 'sgg:6_1' },
  // 시도가 '경기도'라 광역시 '광주'(sido:5) 로 새면 안 된다.
  { label: "경기 '광주시' ≠ 광주광역시", address: '경기도 광주시 역동', expected: 'sgg:31_5' },

  // ── 통합 시도(전남광주통합특별시) ─────────────────────────────────
  { label: '통합시도 → 광주 소속 동구', address: '전남광주통합특별시 동구 예술길 1', expected: 'sgg:5_3' },
  { label: '통합시도 → 광주 소속 북구', address: '전남광주통합특별시 북구 하서로 1', expected: 'sgg:5_4' },
  { label: '통합시도 → 전남 소속 화순군', address: '전남광주통합특별시 화순군 화순읍', expected: 'sgg:38_24' },
  { label: '통합시도 → 전남 소속 목포시', address: '전남광주통합특별시 목포시 백년대로 1', expected: 'sgg:38_8' },
  // 후보를 광주/전남 2개로 한정하므로, 다른 시도에만 있는 시군구는 매칭되지 않아야 한다.
  { label: '통합시도 + 후보 밖 시군구 → null', address: '전남광주통합특별시 강남구 어딘가', expected: null },

  // ── 시군구 없는 광역단체(세종) — 2번째 토큰이 도로명 ────────────────
  { label: '세종(도로명 토큰)', address: '세종특별자치시 다솜로 216 (세종동)', expected: 'sgg:8_1' },
  { label: '세종(도로명 토큰2)', address: '세종특별자치시 중앙공원로 60 (세종동)', expected: 'sgg:8_1' },
  { label: '세종(시도 토큰만)', address: '세종특별자치시', expected: 'sgg:8_1' },

  // ── 매칭 실패는 null 유지 ──────────────────────────────────────────
  // 2026 개편 신설 자치구 — regions 마스터에 없다. 서울로 새지 않고 null 이어야 한다.
  { label: '인천 제물포구(마스터 없음)', address: '인천광역시 제물포구 신포로27번길 80', expected: null },
  { label: '인천 영종구(마스터 없음)', address: '인천광역시 영종구 공항로 272', expected: null },
  { label: '모르는 시도', address: '평안북도 신의주시', expected: null },
  // 시군구가 있는 시도는 2번째 토큰이 틀려도 self-named 폴백이 걸리면 안 된다(서울 전체로 뭉개짐).
  { label: '서울 + 잘못된 시군구 → null', address: '서울특별시 없는구 어딘가', expected: null },
  { label: '시도 토큰만(시군구 있는 시도) → null', address: '서울특별시', expected: null },
  { label: '빈 주소', address: '', expected: null },
  { label: 'null 주소', address: null, expected: null },
];

function main() {
  const index = buildRegionIndex(REGIONS);
  console.log(
    `시도 ${index.sidoIdByName.size}개, self-named 폴백 대상 ${index.selfNamedSggByParentId.size}개` +
      `(${[...index.selfNamedSggByParentId.values()].join(', ') || '-'})\n`,
  );

  let failed = 0;
  for (const c of CASES) {
    const result = matchFestivalRegion(c.address, index);
    const actual = result.matched ? result.regionId : null;
    const via = result.matched ? result.via : result.reason;
    const ok = actual === c.expected;
    if (!ok) failed += 1;
    console.log(
      `  ${ok ? 'OK' : '!!'} ${c.label.padEnd(30)} → ${String(actual).padEnd(12)} ` +
        `[${via}] (기대 ${c.expected})`,
    );
  }

  console.log(
    `\n[festival-region:verify] cases=${CASES.length} passed=${CASES.length - failed} failed=${failed}`,
  );
  if (failed) process.exitCode = 1;
}

main();
