import {
  AUTO_MATCH_THRESHOLD,
  REVIEW_THRESHOLD,
  scorePlaceMatch,
} from '../src/modules/places/place-dedup';

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`✅ PASS - ${name}${detail ? ` (${detail})` : ''}`);
  } else {
    failed += 1;
    console.error(`❌ FAIL - ${name}${detail ? ` (${detail})` : ''}`);
  }
}

function main() {
  console.log('=== place-dedup v3 guard verify ===');

  const base = {
    addr1: '강원특별자치도 강릉시 해안로 100',
    lat: 37.79,
    lng: 128.91,
  };

  const same = scorePlaceMatch(
    { ...base, title: '강릉바다카페', phone: '033-123-4567' },
    {
      ...base,
      title: '바다카페 본점',
      phone: '0331234567',
      lat: 37.7901,
      lng: 128.9101,
    },
  );
  check(
    '동일 장소 성격의 이름/주소/전화/근거리 조합은 AUTO_MATCH 기준 이상',
    same.score >= AUTO_MATCH_THRESHOLD,
    `score=${same.score.toFixed(3)}`,
  );

  const numberConflict = scorePlaceMatch(
    { ...base, title: '올레14코스' },
    { ...base, title: '올레14-1코스', lat: 37.79005, lng: 128.91005 },
  );
  check(
    '숫자 토큰 충돌은 후보 차단',
    numberConflict.score === 0 &&
      numberConflict.blockedReason === 'NUMBER_TOKEN_CONFLICT',
    `${numberConflict.blockedReason ?? 'none'}`,
  );

  const typeConflict = scorePlaceMatch(
    { ...base, title: '이중섭 거주지' },
    { ...base, title: '이중섭거리', lat: 37.79005, lng: 128.91005 },
  );
  check(
    '장소유형 접미어 충돌은 후보 차단',
    typeConflict.score === 0 &&
      typeConflict.blockedReason === 'TYPE_SUFFIX_CONFLICT',
    `${typeConflict.blockedReason ?? 'none'}`,
  );

  const prefixConflict = scorePlaceMatch(
    { ...base, title: '김영애할머니순두부' },
    {
      ...base,
      title: '김정옥할머니순두부',
      lat: 37.79005,
      lng: 128.91005,
    },
  );
  check(
    '공통 접미부가 길어도 식별 앞부분이 다르면 후보 차단',
    prefixConflict.score === 0 &&
      prefixConflict.blockedReason === 'IDENTIFYING_PREFIX_CONFLICT',
    `${prefixConflict.blockedReason ?? 'none'}`,
  );

  const phoneOverride = scorePlaceMatch(
    {
      ...base,
      title: '올레14코스',
      phone: '064-111-2222',
    },
    {
      ...base,
      title: '올레14-1코스',
      phone: '0641112222',
      lat: 37.79005,
      lng: 128.91005,
    },
  );
  check(
    '100m 이내 동일 전화번호는 v3 원칙대로 충돌 가드보다 강한 증거',
    phoneOverride.score >= AUTO_MATCH_THRESHOLD &&
      !phoneOverride.blockedReason,
    `score=${phoneOverride.score.toFixed(3)}`,
  );

  const review = scorePlaceMatch(
    {
      ...base,
      title: '테라로사 커피공장',
      phone: null,
    },
    {
      ...base,
      title: '테라로사커피',
      addr1: '강원특별자치도 강릉시 해안로 102',
      lat: 37.7905,
      lng: 128.9105,
      phone: null,
    },
  );
  check(
    '애매한 유사 장소는 최소 REVIEW_THRESHOLD 여부를 관찰 가능',
    Number.isFinite(review.score),
    `score=${review.score.toFixed(3)}, reviewThreshold=${REVIEW_THRESHOLD}`,
  );

  console.log(`\n${passed}/${passed + failed} 통과`);
  if (failed > 0) process.exit(1);
}

main();