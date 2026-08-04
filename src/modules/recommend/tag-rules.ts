/**
 * 다축(Multi-axis) 장소 태깅 규칙 — docs/06_TAGGING_SCHEME §3·§4.
 *
 * TourAPI 후보는 cat1/cat2/cat3(코드)·contenttypeid 를 들고 온다. 여기서 축 값을 파생한다.
 * 매칭 우선순위:  type 기본  <  cat2(앞5)  <  cat3(앞8) 정밀보정.
 * place_cache 축 컬럼 대신 후보에서 실시간 파생 — deriveAxes* 는 순수함수라
 * 추후 place_cache 미러 적재 시 그대로 재사용 가능(06 §6).
 */

export type Setting = '실내' | '실외' | '혼합';
export type Season = '봄' | '여름' | '가을' | '겨울' | '사계절';
export type Companion = '혼자' | '연인' | '가족' | '친구' | '전부';
export type TimeOfDay = '낮' | '야간' | '종일';
export type Cost = '무료' | '유료';
export type Access = '도보권' | '자차 유리';

export interface Axes {
  type: string; // contentTypeId
  theme: string[];
  setting?: Setting;
  activity: string[]; // 정적·힐링 / 관람 / 액티브 / 체험
  companion: Companion[];
  season: Season[];
  // Group B (상세 필요) — 없으면 undefined
  timeOfDay?: TimeOfDay;
  cost?: Cost;
  access?: Access;
}

type Rule = {
  theme?: string[];
  setting?: Setting;
  activity?: string[];
  companion?: Companion[];
  season?: Season[];
};

// ── contentTypeId 기본값 (최종 폴백) ──────────────────────────────
const TYPE_RULES: Record<string, Rule> = {
  '12': { theme: ['자연'], setting: '실외', activity: ['관람'], companion: ['가족', '연인'], season: ['사계절'] }, // 관광지
  '14': { theme: ['문화'], setting: '실내', activity: ['관람'], companion: ['가족', '혼자'], season: ['사계절'] }, // 문화시설
  '15': { theme: ['축제'], setting: '혼합', activity: ['관람'], companion: ['전부'], season: ['사계절'] }, // 축제/공연
  '25': { theme: ['코스'], setting: '혼합', activity: ['관람'], companion: ['전부'], season: ['사계절'] }, // 여행코스
  '28': { theme: ['액티비티'], setting: '실외', activity: ['액티브'], companion: ['친구', '가족'], season: ['봄', '여름', '가을'] }, // 레포츠
  '32': { theme: ['힐링'], setting: '혼합', activity: ['힐링'], companion: ['연인', '가족'], season: ['사계절'] }, // 숙박
  '38': { theme: ['쇼핑'], setting: '실내', activity: ['관람'], companion: ['친구', '연인'], season: ['사계절'] }, // 쇼핑
  '39': { theme: ['맛집'], setting: '실내', activity: [], companion: ['전부'], season: ['사계절'] }, // 음식점
};

// ── cat2(앞5) 규칙 ────────────────────────────────────────────────
const CAT2_RULES: Record<string, Rule> = {
  A0101: { theme: ['자연'], setting: '실외', activity: ['힐링'], companion: ['가족', '연인'], season: ['사계절'] }, // 자연관광지
  A0102: { theme: ['자연', '힐링'], setting: '실외', activity: ['힐링'], companion: ['가족', '연인'], season: ['봄', '가을'] }, // 관광자원/휴양
  A0201: { theme: ['역사'], setting: '실외', activity: ['관람'], companion: ['연인', '가족'], season: ['봄', '가을'] }, // 역사관광지
  A0202: { theme: ['힐링'], setting: '혼합', activity: ['힐링'], companion: ['가족', '연인'], season: ['사계절'] }, // 휴양관광지
  A0203: { theme: ['체험'], setting: '혼합', activity: ['체험'], companion: ['가족', '친구'], season: ['사계절'] }, // 체험관광지
  A0204: { theme: ['액티비티'], setting: '혼합', activity: ['액티브'], companion: ['가족', '친구'], season: ['사계절'] }, // 산업관광지
  A0205: { theme: ['액티비티'], setting: '혼합', activity: ['액티브'], companion: ['가족', '친구'], season: ['사계절'] }, // 건축/조형물
  A0206: { theme: ['문화'], setting: '실내', activity: ['관람'], companion: ['가족', '혼자'], season: ['사계절'] }, // 문화시설
  A0207: { theme: ['축제'], setting: '혼합', activity: ['관람'], companion: ['전부'], season: ['사계절'] }, // 축제
  A0208: { theme: ['문화'], setting: '실내', activity: ['관람'], companion: ['연인', '친구'], season: ['사계절'] }, // 공연/행사
  A0301: { theme: ['액티비티'], setting: '실외', activity: ['액티브'], companion: ['친구', '가족'], season: ['사계절'] }, // 레포츠소개
  A0302: { theme: ['액티비티'], setting: '실외', activity: ['액티브'], companion: ['친구', '가족'], season: ['봄', '여름', '가을'] }, // 육상레포츠
  A0303: { theme: ['액티비티', '바다'], setting: '실외', activity: ['액티브'], companion: ['친구'], season: ['여름'] }, // 수상레포츠
  A0304: { theme: ['액티비티'], setting: '실외', activity: ['액티브'], companion: ['친구'], season: ['사계절'] }, // 항공레포츠
  A0401: { theme: ['쇼핑'], setting: '실내', activity: ['관람'], companion: ['친구', '연인'], season: ['사계절'] }, // 쇼핑
  A0502: { theme: ['맛집'], setting: '실내', activity: [], companion: ['전부'], season: ['사계절'] }, // 음식점
};

// ── cat3(앞8~9) 정밀 보정 — 06 §3 핵심만 (부분 병합) ────────────────
const CAT3_REFINE: Record<string, Rule> = {
  A01010400: { theme: ['산', '자연', '액티비티'], activity: ['액티브'], season: ['봄', '가을'] }, // 산
  A01011100: { theme: ['바다', '자연'], activity: ['액티브', '힐링'], season: ['여름'] }, // 해수욕장
  A01011200: { theme: ['바다', '자연'], activity: ['힐링'], season: ['여름'] }, // 섬
  A01011300: { theme: ['바다', '자연'], activity: ['힐링'], season: ['사계절'] }, // 항구/포구
  A01010600: { theme: ['자연'], activity: ['힐링'], season: ['여름'] }, // 계곡
  A01010800: { theme: ['자연'], activity: ['힐링'], season: ['여름'] }, // 강
  A01011000: { theme: ['자연'], activity: ['힐링', '관람'], season: ['사계절'] }, // 호수
  A01010500: { theme: ['자연', '힐링'], activity: ['힐링'], season: ['봄', '가을'] }, // 자연생태
  A01020100: { theme: ['자연', '힐링'], activity: ['힐링'], season: ['봄', '가을'] }, // 자연휴양림
  A01020200: { theme: ['자연', '힐링'], activity: ['힐링'], season: ['봄', '가을'] }, // 수목원
  A02010100: { theme: ['역사'], activity: ['관람'], season: ['봄', '가을'] }, // 고궁
  A02010200: { theme: ['역사'], activity: ['관람'], season: ['봄', '가을'] }, // 성
  A02010700: { theme: ['역사'], activity: ['관람'], companion: ['연인', '가족'], season: ['봄', '가을'] }, // 유적지
  A02010800: { theme: ['역사', '사찰'], setting: '혼합', activity: ['정적', '힐링'], companion: ['혼자', '가족'], season: ['사계절'] }, // 사찰
  A02010900: { theme: ['역사', '사찰'], setting: '혼합', activity: ['정적'], companion: ['혼자'], season: ['사계절'] }, // 종교성지
  A02011000: { theme: ['역사', '체험'], activity: ['관람', '체험'], companion: ['가족'], season: ['사계절'] }, // 민속마을
  A02010600: { theme: ['역사'], activity: ['관람'], companion: ['가족'], season: ['사계절'] }, // 고택
  A02060100: { theme: ['문화'], setting: '실내', activity: ['관람'], companion: ['가족', '혼자'], season: ['사계절'] }, // 박물관
  A02060300: { theme: ['문화'], setting: '실내', activity: ['관람'], companion: ['가족', '혼자'], season: ['사계절'] }, // 전시관
  A02060500: { theme: ['문화'], setting: '실내', activity: ['관람'], companion: ['연인', '혼자'], season: ['사계절'] }, // 미술관/화랑
  A02060700: { theme: ['문화'], setting: '실내', activity: ['관람'], companion: ['연인', '친구'], season: ['사계절'] }, // 공연장
  A03022600: { theme: ['캠핑', '자연'], setting: '실외', activity: ['액티브'], companion: ['가족', '친구'], season: ['봄', '여름', '가을'] }, // 야영장/오토캠핑
  A03021000: { theme: ['액티비티'], setting: '실외', activity: ['액티브'], companion: ['친구', '가족'], season: ['겨울'] }, // 스키/스노보드
  A05020100: { theme: ['맛집'], setting: '실내', companion: ['전부'] }, // 한식
  A05020900: { theme: ['감성카페'], setting: '실내', activity: ['정적'], companion: ['연인', '혼자', '친구'], season: ['사계절'] }, // 카페/전통찻집
};

function mergeRule(base: Rule, over?: Rule): Rule {
  if (!over) return base;
  return {
    // theme 은 문서화된 우선순위(type 기본 < cat2 < cat3)대로 "교체" — setting/companion/season 과 동일 원칙.
    // 이전엔 합집합이라 type 기본값(예: 관광지=자연)이 cat2/cat3 의 더 정확한 theme(힐링·체험 등) 뒤에도
    // 안 지워지고 남아, classifyCategory 의 자연 분기가 먼저 걸려버리는 오분류가 있었음(QA 버그2).
    theme: over.theme ?? base.theme,
    setting: over.setting ?? base.setting,
    activity: [...new Set([...(base.activity ?? []), ...(over.activity ?? [])])],
    companion: over.companion ?? base.companion,
    season: over.season ?? base.season,
  };
}

/** Group A — 목록 아이템(cat 코드)만으로 축 파생. 0비용, 모든 후보에 부여. */
export function deriveAxesFromCategory(item: Record<string, any>): Axes {
  const type = String(item.contenttypeid ?? '');
  const cat2 = String(item.cat2 ?? '').slice(0, 5);
  const cat3 = String(item.cat3 ?? '').slice(0, 9);

  let rule: Rule = TYPE_RULES[type] ?? { theme: [], activity: [], companion: ['전부'], season: ['사계절'], setting: '혼합' };
  rule = mergeRule(rule, CAT2_RULES[cat2]);
  rule = mergeRule(rule, CAT3_REFINE[cat3]);

  return {
    type,
    theme: rule.theme ?? [],
    setting: rule.setting,
    activity: rule.activity ?? [],
    companion: (rule.companion ?? ['전부']) as Companion[],
    season: (rule.season ?? ['사계절']) as Season[],
  };
}

/** Group B — detailIntro2 로 시간대·비용·접근 보정(유형별 필드명 상이). */
export function deriveAxesFromIntro(axes: Axes, intro: Record<string, any> | null | undefined): Axes {
  if (!intro) return axes;
  const type = axes.type;
  const pick = (...keys: string[]) => keys.map((k) => intro[k]).find((v) => v != null && v !== '') as string | undefined;

  // 운영시간 (유형별)
  const timeStr = pick('usetime', 'usetimeculture', 'usetimeleports', 'opentimefood', 'checkintime');
  let timeOfDay: TimeOfDay | undefined;
  if (timeStr) {
    const s = String(timeStr);
    if (/24\s*시간|24h|종일|상시/i.test(s)) timeOfDay = '종일';
    else {
      // 마지막 종료시각 추출 → 20시 이후면 야간
      const hours = [...s.matchAll(/(\d{1,2})\s*:/g)].map((m) => +m[1]);
      const end = hours.length ? Math.max(...hours) : undefined;
      timeOfDay = end != null && end >= 20 ? '야간' : '낮';
    }
  }

  // 요금 (유형별)
  const feeStr = pick('usefee', 'usefeeculture', 'usefeeleports');
  let cost: Cost | undefined;
  if (feeStr != null) cost = /무료|없음|free/i.test(String(feeStr)) ? '무료' : '유료';
  else if (['12', '32'].includes(type)) cost = '무료'; // 자연·숙박 기본 무료 경향

  // 주차 → 접근
  const parkStr = pick('parking', 'parkingculture', 'parkingleports', 'parkingfood', 'parkinglodging');
  let access: Access | undefined;
  if (parkStr != null) access = /가능|있음|무료|유료|주차장/i.test(String(parkStr)) ? '자차 유리' : '도보권';

  return { ...axes, timeOfDay, cost, access };
}

// ── 온보딩 값 ↔ 축 매핑 ───────────────────────────────────────────
/** travelStyles(온보딩 라벨) → 테마 동의어 확장 */
// 맛집·감성카페·카페 항목 없음 — 음식점·카페(contentTypeId 39)는 AI 추천 후보에서 제외되어
// 어떤 후보도 해당 theme 을 가질 수 없음. 온보딩에 남아있다면 이 매핑이 없어 항상 미매칭(0점)으로
// 조용히 무시된다 — travelStyles 옵션 목록(프론트) 쪽에서도 제거 필요.
const STYLE_SYNONYMS: Record<string, string[]> = {
  힐링: ['자연', '힐링'],
  자연: ['자연', '바다', '산'],
  바다: ['바다', '자연'],
  산: ['산', '자연', '액티비티'],
  역사: ['역사', '사찰'],
  문화: ['문화'],
  액티비티: ['액티비티', '캠핑', '바다'],
  캠핑: ['캠핑', '자연', '액티비티'],
  체험: ['체험'],
  쇼핑: ['쇼핑'],
};

export function expandStyles(styles: string[]): Set<string> {
  const out = new Set<string>();
  for (const s of styles) {
    out.add(s);
    for (const syn of STYLE_SYNONYMS[s] ?? []) out.add(syn);
  }
  return out;
}

export const COMPANION_MAP: Record<string, Companion> = {
  solo: '혼자',
  friend: '친구',
  couple: '연인',
  family: '가족',
};

/** 0~1 축 매칭 헬퍼 */
export function themeMatch(userThemes: Set<string>, placeThemes: string[]): number {
  // 정보 없음(유저 취향 미설정 또는 장소 theme 미분류)은 감점이 아니라 중립 — 다른 축과 동일 원칙
  if (!userThemes.size || !placeThemes.length) return 0.5;
  const hit = placeThemes.filter((t) => userThemes.has(t)).length;
  return Math.min(1, hit / Math.min(placeThemes.length, 2));
}

export function companionMatch(userCompanion: string | null | undefined, place: Companion[]): number {
  if (!userCompanion) return 0.5; // 미설정 중립
  const k = COMPANION_MAP[userCompanion];
  if (!k) return 0.5;
  if (place.includes('전부')) return 0.7;
  return place.includes(k) ? 1 : 0.2;
}

export function seasonMatch(ctxSeason: Season, place: Season[]): number {
  if (place.includes('사계절')) return 0.7;
  return place.includes(ctxSeason) ? 1 : 0.2;
}

export function timeMatch(ctxTime: TimeOfDay, place: TimeOfDay | undefined): number {
  if (!place) return 0.5;
  if (place === '종일') return 0.8;
  return place === ctxTime ? 1 : 0.3;
}

export function accessMatch(transport: string | null | undefined, place: Access | undefined): number {
  if (!place || !transport) return 0.5;
  if (transport === 'car') return place === '자차 유리' ? 1 : 0.6;
  // walk/transit
  return place === '도보권' ? 1 : 0.4;
}

export function budgetMatch(budget: string | null | undefined, place: Cost | undefined): number {
  if (!place || !budget) return 0.5;
  if (budget === 'low') return place === '무료' ? 1 : 0.3;
  if (budget === 'premium') return 0.8; // 예산 여유 → 무료/유료 무관
  return place === '무료' ? 0.8 : 0.6; // normal
}

// ── 컨텍스트 파생 ─────────────────────────────────────────────────
export function seasonOf(month1to12: number): Season {
  if (month1to12 >= 3 && month1to12 <= 5) return '봄';
  if (month1to12 >= 6 && month1to12 <= 8) return '여름';
  if (month1to12 >= 9 && month1to12 <= 11) return '가을';
  return '겨울';
}

export function timeOfDayOf(hour0to23: number): TimeOfDay {
  return hour0to23 >= 18 || hour0to23 < 6 ? '야간' : '낮';
}

// ── AI 추천 범위 밖 유형(source-aware, 결정 S-5) ────────────────────────
// 39=음식점/카페, 32=숙박. 2026-07-21·22엔 소스 불문 전체 제외였으나, 재검토(결정 S) 결과
// 문제는 "개인편차 큰 카테고리"가 아니라 "TourAPI 카페·맛집 데이터가 얕다"는 소스 품질이었음이 확인됨.
//   - 숙박(32): 예약 결정 영역이라 코스 스톱이 아님 — 소스 불문 영구 제외(결정 S-1), 변경 없음.
//   - 음식점·카페(39): TourAPI 는 데이터 부실로 계속 제외(결정 S-3)하되, 카카오 Local 소스는 통과시켜
//     개인화 레인으로 부활(결정 S-2/S-5).
// 후보 수집 코드는 반드시 이 헬퍼로 걸러야 함 — 호출부마다 필터를 재구현하면 하나만 빠뜨려도 정책이 샌다.
const EXCLUDED_CONTENT_TYPES = new Set(['39', '32']);
const PERMANENTLY_EXCLUDED_CONTENT_TYPES = new Set(['32']); // 숙박 — source 불문(결정 S-1)

export function isExcludedCandidate(item: Record<string, any>, source: 'tour' | 'kakao' = 'tour'): boolean {
  const type = String(item.contenttypeid);
  if (PERMANENTLY_EXCLUDED_CONTENT_TYPES.has(type)) return true;
  if (source === 'kakao') return false;
  return EXCLUDED_CONTENT_TYPES.has(type);
}

/** 범용 코사인 유사도. 한쪽이 영벡터(신호 없음)면 0.5 중립 반환 — 감점도 가점도 아님. */
export function cosineSim(a: number[], b: number[]): number {
  const dot = a.reduce((s, v, i) => s + v * b[i], 0);
  const magA = Math.sqrt(a.reduce((s, v) => s + v * v, 0));
  const magB = Math.sqrt(b.reduce((s, v) => s + v * v, 0));
  if (magA === 0 || magB === 0) return 0.5;
  return dot / (magA * magB);
}

// 점수 가중치 — 06 §5 (합 1.00)
export const WEIGHTS = {
  theme: 0.3,
  region: 0.2,
  companion: 0.12,
  season: 0.1,
  time: 0.08,
  access: 0.1,
  budget: 0.05,
  pop: 0.05,
};

// ── B9 코스 생성용 분류 (Stage 2) ───────────────────────────────────
// 결정 Q: 기존 theme/activity/setting 축(위 Group A/B) 위에 투영해서 파생.
// 별도 태깅 파이프라인을 새로 만들지 않는 이유: theme 이 이미 cat 코드에서 세분화되어
// 있어 두 체계를 따로 두면 같은 cat 코드가 서로 다른 라벨로 갈라지는 드리프트가 생긴다.
// 순수함수 — place_cache 미러가 붙기 전까진 요청 시점에 매번 계산(결정 J), 테이블 없음.
export type Category = '자연' | '역사문화' | '액티비티' | '힐링';
export type Mood = '조용한' | '북적이는' | '로컬' | '핫플' | '인스타감성' | '전통적' | '자연친화';

export const TAG_MODEL_VERSION = 'v1-axes-projection';

/** theme/activity → 단일 주라벨. 순서가 우선순위(먼저 매치되는 쪽으로 귀속). */
export function classifyCategory(axes: Axes): Category {
  const t = axes.theme;
  if (t.includes('역사') || t.includes('사찰') || t.includes('문화')) return '역사문화';
  if (t.includes('액티비티') || t.includes('캠핑') || axes.activity.includes('액티브')) return '액티비티';
  if (t.includes('자연') || t.includes('바다') || t.includes('산')) return '자연';
  // 맛집·카페·쇼핑·체험·축제 등 4종에 안 걸치는 것들 → 코스 안에서는 쉬어가는 성격으로 취급
  return '힐링';
}

// overview 텍스트에서만 판단(키워드 기반, DB 신호 없음 — 인기수는 Stage 3 popularity 축에서 별도 처리)
const MOOD_KEYWORDS: Partial<Record<Mood, RegExp>> = {
  핫플: /핫플레이스|핫플|인생샷|포토스팟|sns\s?명소|요즘\s?뜨는/i,
  인스타감성: /인스타|감성\s?사진|포토존|뷰맛집|무드있는/i,
  로컬: /전통\s?시장|로컬|향토|현지인|골목/i,
};

/** theme/activity/setting → 다중 분위기 라벨(0개 이상). */
export function deriveMoods(axes: Axes, overview?: string | null): Mood[] {
  const moods = new Set<Mood>();

  if (axes.activity.includes('정적') || axes.activity.includes('힐링')) moods.add('조용한');
  if (axes.theme.includes('축제') || axes.type === '15' || (axes.activity.includes('액티브') && axes.companion.includes('전부')))
    moods.add('북적이는');
  if (axes.theme.includes('역사') || axes.theme.includes('사찰')) moods.add('전통적');
  if (axes.theme.includes('자연') || axes.theme.includes('바다') || axes.theme.includes('산') || axes.theme.includes('캠핑'))
    moods.add('자연친화');

  if (overview) {
    for (const [mood, re] of Object.entries(MOOD_KEYWORDS) as [Mood, RegExp][]) {
      if (re.test(overview)) moods.add(mood);
    }
  }

  return [...moods];
}

// ── 역사 랜드마크 이름 보정(QA 버그2, cat 공백/느슨한 TourAPI 분류 임시 보완) ──────────
// 첨성대·경복궁은 TourAPI 가 cat1/cat2/cat3 를 아예 비워둔 데이터 결손이라 규칙표 확장으로 못 잡고,
// 대가야 역사테마관광지는 cat2=A0202(휴양관광지)로 실제보다 느슨하게 분류돼 있어 규칙표만으론 역사문화가
// 안 됨. 셋 다 이름에 명확한 역사 토큰이 있어 이걸로만 좁게 보정 — "성"·"릉" 같은 느슨한 substring 은
// 상호명 오탐(예: 궁중족발, OO성형외과)이 나서 제외하고, 끝자리 고유명사 패턴(궁/왕릉/릉/읍성/산성/도성)과
// 첨성대·역사테마 같은 확정적 복합어만 허용한다. type(관광지/문화시설)·cat1(비어있거나 인문 A02 계열)
// 가드까지 통과해야 적용 — 자연(A01) 코드가 실제로 붙어있으면 보정하지 않아 새 오분류를 막는다.
// 근본 해법(overview 기반 v2 분류)은 별도 과제로 남겨둠 — 이건 랜드마크용 임시 보완일 뿐.
const HISTORY_NAME_ANYWHERE = /(첨성대|역사테마|고궁)/;
const HISTORY_NAME_SUFFIX = /(궁|왕릉|릉|읍성|산성|도성)$/;

function looksHistoricalByName(item: Record<string, any>): boolean {
  const title = String(item.title ?? '').trim();
  if (!HISTORY_NAME_ANYWHERE.test(title) && !HISTORY_NAME_SUFFIX.test(title)) return false;
  const type = String(item.contenttypeid ?? '');
  if (type !== '12' && type !== '14') return false; // 관광지·문화시설 외(매장·음식점 등)는 이름만으론 보정 안 함
  const cat1 = String(item.cat1 ?? '');
  return cat1 === '' || cat1 === 'A02'; // 데이터 결손(공백) 또는 인문 대분류만 허용, 자연(A01) 코드면 보정 안 함
}

export interface PlaceTagResult {
  category: Category;
  moods: Mood[];
  modelVersion: string;
}

/** Stage 2 진입점 — cat1~3+contenttypeid(목록) + overview(있으면) → {category, moods, modelVersion} */
export function classifyPlace(item: Record<string, any>, overview?: string | null): PlaceTagResult {
  const axes = deriveAxesFromCategory(item);
  let category = classifyCategory(axes);
  if (category !== '역사문화' && looksHistoricalByName(item)) category = '역사문화';
  return {
    category,
    moods: deriveMoods(axes, overview),
    modelVersion: TAG_MODEL_VERSION,
  };
}

// ── AI-DATA-002: 장소 마스터(Place) 분류 파생 ────────────────────────
// 위 Category/Mood(코스 스코어링용 4종 테마·분위기 축)와는 별개 체계 — place_id 가 생기기 전부터
// 있던 요청 시점 실시간 파생값이라 지금 당장 통합하지 않는다(회귀 위험, prisma/schema.prisma Place
// 모델 코멘트 참고). 여기 함수들은 scripts/preprocess-places.ts 에서만 쓰는 새 분류 축.

export type PlaceCategoryCode = 'ATTRACTION' | 'CULTURE' | 'FOOD' | 'CAFE' | 'ACTIVITY' | 'SHOPPING' | 'ACCOMMODATION' | 'OTHER';
export type PlaceOptimizationRole = 'VISIT' | 'MEAL' | 'CAFE_BREAK' | 'STAY_ANCHOR';

// TourAPI contentTypeId → category_code. 15(축제)·25(여행코스 메타상품)는 8종 상위분류에 대응하는
// 값이 없어 OTHER — 원 구분은 subcategory_code/source_category 에 그대로 보존되니 정보 손실 아님.
const CONTENT_TYPE_TO_CATEGORY_CODE: Record<string, PlaceCategoryCode> = {
  '12': 'ATTRACTION',
  '14': 'CULTURE',
  '15': 'OTHER',
  '25': 'OTHER',
  '28': 'ACTIVITY',
  '32': 'ACCOMMODATION',
  '38': 'SHOPPING',
  '39': 'FOOD',
};

/** ④ category_code 파생 — TourAPI 는 contentTypeId, 카카오는 수집 시점에 이미 정해진 lane(cafe/food)으로 판단. */
export function derivePlaceCategoryCode(item: Record<string, any>, source: 'tour' | 'kakao', kakaoLane?: 'cafe' | 'food'): PlaceCategoryCode {
  if (source === 'kakao') {
    if (kakaoLane === 'cafe') return 'CAFE';
    if (kakaoLane === 'food') return 'FOOD';
    return 'OTHER';
  }
  return CONTENT_TYPE_TO_CATEGORY_CODE[String(item.contenttypeid ?? '')] ?? 'OTHER';
}

/** ⑥ optimization_role 파생 — category_code 에서 결정론적으로 도출(별도 규칙표 불필요). */
export function deriveOptimizationRole(categoryCode: PlaceCategoryCode): PlaceOptimizationRole {
  if (categoryCode === 'ACCOMMODATION') return 'STAY_ANCHOR';
  if (categoryCode === 'FOOD') return 'MEAL';
  if (categoryCode === 'CAFE') return 'CAFE_BREAK';
  return 'VISIT';
}

/** ③ subcategory_code — 원 출처의 세분류. TourAPI 는 cat3(소분류, 없으면 cat2), 카카오는 category_name 말단. */
export function derivePlaceSubcategoryCode(item: Record<string, any>, source: 'tour' | 'kakao'): string | null {
  if (source === 'kakao') {
    const raw = String(item.category_name ?? item.kakaoCategoryName ?? '').trim();
    if (!raw) return null;
    const segments = raw.split('>').map((s) => s.trim());
    return segments[segments.length - 1] || null;
  }
  const cat3 = String(item.cat3 ?? '').trim();
  if (cat3) return cat3;
  const cat2 = String(item.cat2 ?? '').trim();
  return cat2 || null;
}

// ⑦ source_category/source_subcategory(원본 카테고리명·경로 보존)는 AI-DATA-003 ④ 로 요구사항이
// 구체화되면서 src/modules/places/place-normalizer.ts 로 옮겨졌다(TourAPI 쪽은 categoryCode2 로
// 실제 명칭까지 붙여야 해서 비동기 조회가 필요 — 이 파일의 다른 함수들처럼 순수 동기함수로 못 둠).
