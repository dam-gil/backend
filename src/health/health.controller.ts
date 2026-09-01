import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { HealthResponseDto } from './dto/health-response.dto';
import { HealthService } from './health.service';

// 전역 프리픽스(/api/v1) 제외 대상 → 실제 경로는 GET /health
// AI-SRV-013 — 인프라 프로브(로드밸런서·모니터링)가 매우 자주 찌르므로 rate limit 전면 예외.
// 주의: @SkipThrottle() 을 인자 없이 쓰면 'default' tier 만 스킵됨(라이브러리 기본값) — 등록된
// tier(burst/default) 이름을 전부 명시해야 진짜 완전 예외가 된다(실측으로 확인한 함정).
@SkipThrottle({ default: true, burst: true })
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @ApiOperation({ summary: '헬스체크 — DB·Redis·외부 API 키 상태와 당일 외부 호출 통계(전역 프리픽스·rate limit 제외)' })
  @ApiResponse({ status: 200, type: HealthResponseDto })
  @Get()
  check() {
    return this.health.check();
  }
}
