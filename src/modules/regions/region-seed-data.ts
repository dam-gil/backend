/**
 * COM-DATA-003 지역 코드 표준화 — 시드 데이터.
 * 출처: TourAPI areaCode2(시도 전체 + 강원/경북 시군구, 2026-08-03 실호출로 확인).
 * 완벽한 전국 시군구 커버리지가 목표가 아니라 "표준 체계 + 조회 함수"가 목표라, 시군구는
 * 강원·경북 두 지역만 우선 시드(검증 시나리오가 이 두 지역에 있음) — 나머지는 후속 확장(00_STATUS 갭#16).
 */

export interface SidoSeed {
  areaCode: number;
  name: string;
  lat: number;
  lng: number;
  aliases: string[]; // 정식명 외 흔히 쓰는 축약/구명칭 — 시군구처럼 접미사 규칙만으론 못 잡아서 수동 나열
}

export interface SigunguSeed {
  sigunguCode: number;
  name: string;
  lat: number;
  lng: number;
}

export const SIDO_SEED: SidoSeed[] = [
  { areaCode: 1, name: '서울특별시', lat: 37.5665, lng: 126.978, aliases: ['서울'] },
  { areaCode: 2, name: '인천광역시', lat: 37.4563, lng: 126.7052, aliases: ['인천'] },
  { areaCode: 3, name: '대전광역시', lat: 36.3504, lng: 127.3845, aliases: ['대전'] },
  { areaCode: 4, name: '대구광역시', lat: 35.8714, lng: 128.6014, aliases: ['대구'] },
  { areaCode: 5, name: '광주광역시', lat: 35.1595, lng: 126.8526, aliases: ['광주'] },
  { areaCode: 6, name: '부산광역시', lat: 35.1796, lng: 129.0756, aliases: ['부산'] },
  { areaCode: 7, name: '울산광역시', lat: 35.5384, lng: 129.3114, aliases: ['울산'] },
  { areaCode: 8, name: '세종특별자치시', lat: 36.48, lng: 127.289, aliases: ['세종'] },
  { areaCode: 31, name: '경기도', lat: 37.4138, lng: 127.5183, aliases: ['경기'] },
  { areaCode: 32, name: '강원특별자치도', lat: 37.8228, lng: 128.1555, aliases: ['강원', '강원도'] },
  { areaCode: 33, name: '충청북도', lat: 36.8, lng: 127.7, aliases: ['충북'] },
  { areaCode: 34, name: '충청남도', lat: 36.5184, lng: 126.8, aliases: ['충남'] },
  { areaCode: 35, name: '경상북도', lat: 36.4919, lng: 128.8889, aliases: ['경북'] },
  { areaCode: 36, name: '경상남도', lat: 35.4606, lng: 128.2132, aliases: ['경남'] },
  { areaCode: 37, name: '전북특별자치도', lat: 35.7175, lng: 127.153, aliases: ['전북', '전라북도'] },
  { areaCode: 38, name: '전라남도', lat: 34.8161, lng: 126.463, aliases: ['전남'] },
  { areaCode: 39, name: '제주특별자치도', lat: 33.4996, lng: 126.5312, aliases: ['제주', '제주도'] },
];

/** 강원(32) 시군구 — TourAPI areaCode2(areaCode=32) 그대로. */
export const GANGWON_SIGUNGU: SigunguSeed[] = [
  { sigunguCode: 1, name: '강릉시', lat: 37.7519, lng: 128.8761 },
  { sigunguCode: 2, name: '고성군', lat: 38.3787, lng: 128.4678 },
  { sigunguCode: 3, name: '동해시', lat: 37.5247, lng: 129.1143 },
  { sigunguCode: 4, name: '삼척시', lat: 37.45, lng: 129.1656 },
  { sigunguCode: 5, name: '속초시', lat: 38.207, lng: 128.5918 },
  { sigunguCode: 6, name: '양구군', lat: 38.1096, lng: 127.9898 },
  { sigunguCode: 7, name: '양양군', lat: 38.0755, lng: 128.619 },
  { sigunguCode: 8, name: '영월군', lat: 37.1836, lng: 128.4617 },
  { sigunguCode: 9, name: '원주시', lat: 37.3422, lng: 127.9202 },
  { sigunguCode: 10, name: '인제군', lat: 38.0698, lng: 128.1707 },
  { sigunguCode: 11, name: '정선군', lat: 37.3806, lng: 128.6608 },
  { sigunguCode: 12, name: '철원군', lat: 38.1465, lng: 127.3134 },
  { sigunguCode: 13, name: '춘천시', lat: 37.8813, lng: 127.7298 },
  { sigunguCode: 14, name: '태백시', lat: 37.164, lng: 128.9856 },
  { sigunguCode: 15, name: '평창군', lat: 37.3705, lng: 128.39 },
  { sigunguCode: 16, name: '홍천군', lat: 37.697, lng: 127.8888 },
  { sigunguCode: 17, name: '화천군', lat: 38.1063, lng: 127.7083 },
  { sigunguCode: 18, name: '횡성군', lat: 37.4917, lng: 127.9847 },
];

/** 경북(35) 시군구 — TourAPI areaCode2(areaCode=35) 그대로(코드 5 결번은 원본 API 그대로 반영). */
export const GYEONGBUK_SIGUNGU: SigunguSeed[] = [
  { sigunguCode: 1, name: '경산시', lat: 35.8252, lng: 128.7415 },
  { sigunguCode: 2, name: '경주시', lat: 35.8562, lng: 129.2247 },
  { sigunguCode: 3, name: '고령군', lat: 35.7263, lng: 128.2629 },
  { sigunguCode: 4, name: '구미시', lat: 36.1195, lng: 128.3446 },
  { sigunguCode: 6, name: '김천시', lat: 36.1398, lng: 128.1135 },
  { sigunguCode: 7, name: '문경시', lat: 36.5866, lng: 128.1868 },
  { sigunguCode: 8, name: '봉화군', lat: 36.8931, lng: 128.7326 },
  { sigunguCode: 9, name: '상주시', lat: 36.4108, lng: 128.159 },
  { sigunguCode: 10, name: '성주군', lat: 35.9192, lng: 128.2828 },
  { sigunguCode: 11, name: '안동시', lat: 36.5684, lng: 128.7294 },
  { sigunguCode: 12, name: '영덕군', lat: 36.4152, lng: 129.3657 },
  { sigunguCode: 13, name: '영양군', lat: 36.6666, lng: 129.1124 },
  { sigunguCode: 14, name: '영주시', lat: 36.8055, lng: 128.6239 },
  { sigunguCode: 15, name: '영천시', lat: 35.9733, lng: 128.9386 },
  { sigunguCode: 16, name: '예천군', lat: 36.6577, lng: 128.4526 },
  { sigunguCode: 17, name: '울릉군', lat: 37.4845, lng: 130.9057 },
  { sigunguCode: 18, name: '울진군', lat: 36.993, lng: 129.4002 },
  { sigunguCode: 19, name: '의성군', lat: 36.3527, lng: 128.697 },
  { sigunguCode: 20, name: '청도군', lat: 35.6474, lng: 128.7342 },
  { sigunguCode: 21, name: '청송군', lat: 36.4359, lng: 129.0572 },
  { sigunguCode: 22, name: '칠곡군', lat: 35.9955, lng: 128.4016 },
  { sigunguCode: 23, name: '포항시', lat: 36.019, lng: 129.3435 },
];

export const SIGUNGU_SEED_BY_AREA: Record<number, SigunguSeed[]> = {
  32: GANGWON_SIGUNGU,
  35: GYEONGBUK_SIGUNGU,
};

/** 관광 비행정 지명(행정구역이 아닌 별칭) — 자동화 불가라 사람이 큐레이션. alias → (areaCode, sigunguCode). */
export interface TouristAliasSeed {
  alias: string;
  areaCode: number;
  sigunguCode: number;
  note: string;
}

export const TOURIST_ALIAS_SEED: TouristAliasSeed[] = [
  { alias: '묵호', areaCode: 32, sigunguCode: 3, note: '동해시 관광 지명(옛 묵호읍 일대, 행정동 아님)' },
  { alias: '정동진', areaCode: 32, sigunguCode: 1, note: '강릉시 강동면 소재 관광 지명' },
  { alias: '안목해변', areaCode: 32, sigunguCode: 1, note: '강릉시 소재 해변, 커피거리로 유명' },
  { alias: '황리단길', areaCode: 35, sigunguCode: 2, note: '경주시 황남동 일대 관광 거리명(행정구역 아님)' },
  { alias: '첨성대', areaCode: 35, sigunguCode: 2, note: '경주시 소재 랜드마크명(비행정구역)' },
  { alias: '보문단지', areaCode: 35, sigunguCode: 2, note: '경주시 보문관광단지(행정동 아님)' },
];
