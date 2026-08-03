/**
 * AI-SRV-012 — 부분 실패 격리 공통 문구. B8(recommend)·B9(courses) 둘 다 같은 의미
 * ("이번 요청에서 어떤 외부 소스가 저하됐는지")라 중복 구현하지 않고 공유.
 */
export function buildDegradedNotice(degraded: Set<string>): string | undefined {
  if (!degraded.size) return undefined;
  const names = [...degraded].map((s) => (s === 'tour' ? 'TourAPI(관광지 정보)' : '카카오(카페·맛집 정보)'));
  return `일부 정보가 제한된 상태로 만들어졌어요(${names.join(', ')} 일시 장애) — 잠시 후 다시 시도하면 더 채워질 수 있어요.`;
}
