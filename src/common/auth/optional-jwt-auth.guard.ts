import { ExecutionContext, Injectable } from '@nestjs/common';
import { JwtAuthGuard } from './jwt-auth.guard';

/**
 * 비인증 라우트에 "로그인했으면 뷰어를 알아내고, 아니면 그대로 통과" 를 붙이는 가드
 * (2026-09-17, 애플 재심사 대응 — 차단 필터 커버리지).
 *
 * 왜 필요한가: `/public/trips`·`/search/*` 는 가드가 없어 **뷰어를 식별할 수 없고**, 차단은 본질적으로
 * 뷰어별 개념이라 필터를 걸 방법이 없었다. 그렇다고 인증 필수로 바꾸면 비인증 공개 계약이 깨진다.
 * 이 가드는 토큰이 있으면 `req.user` 를 채워 차단 필터를 태우고, 없으면 익명으로 통과시킨다.
 *
 * ⚠️ `handleRequest` 오버라이드가 아니다: 그건 `@nestjs/passport` 의 `AuthGuard()` API 인데,
 * 이 리포의 `JwtAuthGuard` 는 passport 를 안 쓰고 `implements CanActivate` 로 직접 짠 가드라
 * 그런 훅이 없다. 대신 `canActivate` 를 감싼다 — 검증 로직은 `super` 에 단일 소스로 남고
 * 여기엔 복제본이 생기지 않는다.
 *
 * 토큰이 **만료·위조**된 경우도 401 이 아니라 익명 취급이다(의도적): 공개 라우트는 원래 토큰 없이도
 * 200 이므로, 토큰이 상했다고 401 을 주면 "로그인 안 한 것보다 못한" 회귀가 된다. 심사관 세션의
 * 액세스 토큰이 도중에 만료돼도 공개 목록은 그대로 보인다. 인가가 필요한 라우트는 여전히
 * `JwtAuthGuard` 를 쓰므로 이 완화가 보호 대상에 새지 않는다.
 *
 * 실패 시 `req.user` 는 건드리지 않는다 — `JwtAuthGuard` 가 검증 성공 후에만 세팅하므로
 * 익명 요청에서는 `undefined` 로 남고, 컨트롤러는 `@CurrentUser() u?: AuthUser` 로 받는다.
 */
@Injectable()
export class OptionalJwtAuthGuard extends JwtAuthGuard {
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    try {
      return await super.canActivate(ctx);
    } catch {
      return true; // 토큰 없음/만료/위조 → 비로그인 뷰어로 취급
    }
  }
}
