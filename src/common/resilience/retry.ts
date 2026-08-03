/**
 * AI-SRV-012 — 얇은 재시도 래퍼. 풀 서킷브레이커 라이브러리 없이 타임아웃+제한재시도+지수백오프만
 * (과설계 금지). 재시도 여부는 호출부가 던지는 에러의 `retryable` 플래그로 판단 — 네트워크/타임아웃/
 * 5xx 만 true, 4xx·설정오류·API 자체 응답오류(예: TourAPI resultCode)는 false 로 던져야 한다.
 */
export interface RetryableError {
  retryable?: boolean;
}

export interface RetryOptions {
  maxAttempts?: number; // 기본 3(최초 1회 + 재시도 2회)
  baseDelayMs?: number; // 기본 300ms, 시도마다 2배(지수 백오프)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 300;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      lastErr = e;
      const retryable = (e as RetryableError)?.retryable === true;
      if (!retryable || attempt === maxAttempts) throw e;
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw lastErr;
}
