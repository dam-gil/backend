import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import { BullModule } from '@nestjs/bullmq';
import { RequestLoggerMiddleware } from './common/logging/request-logger.middleware';
import { AppThrottlerGuard } from './common/throttling/app-throttler.guard';
import { BURST_LIMIT, BURST_TTL_MS, DEFAULT_LIMIT, DEFAULT_TTL_MS } from './common/throttling/throttle.config';
import { PrismaModule } from './prisma/prisma.module';
import { RedisModule } from './redis/redis.module';
import { parseRedisConnection } from './redis/redis-connection';
import { CacheModule } from './common/cache/cache.module';
import { ExternalApiStatsModule } from './common/external-stats/external-api-stats.module';
import { S3Module } from './integrations/s3/s3.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { HealthModule } from './health/health.module';
import { PlacesModule } from './modules/places/places.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { TripsModule } from './modules/trips/trips.module';
import { MediaModule } from './modules/media/media.module';
import { FeedModule } from './modules/feed/feed.module';
import { SocialModule } from './modules/social/social.module';
import { ModerationModule } from './modules/moderation/moderation.module';
import { RecommendModule } from './modules/recommend/recommend.module';
import { CoursesModule } from './modules/courses/courses.module';
import { RegionsModule } from './modules/regions/regions.module';
import { BlockFilterModule } from './common/moderation/block-filter.module';
import { SettingsModule } from './modules/settings/settings.module';
import { SearchModule } from './modules/search/search.module';
import { MapModule } from './modules/map/map.module';
import { BehaviorLoggerModule } from './common/behavior/behavior-logger.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }), // .env 전역 로드
    JwtModule.register({}), // AppThrottlerGuard 가 Authorization 헤더의 JWT sub 를 읽어 tracker 키로 씀(검증 없이 decode 만)
    ThrottlerModule.forRoot([
      { name: 'burst', ttl: BURST_TTL_MS, limit: BURST_LIMIT }, // AI-SRV-013 — 짧은 창 버스트 차단
      { name: 'default', ttl: DEFAULT_TTL_MS, limit: DEFAULT_LIMIT }, // AI-SRV-013 — 엔드포인트별 분당 기본 한도
    ]),
    // AI-SRV-005 — BullMQ 전역 연결 설정(큐별 등록은 각 기능 모듈에서 BullModule.registerQueue).
    // RedisService(캐시/쿼터용, maxRetriesPerRequest:1 로 짧게 실패)와는 별개 커넥션 — BullMQ 는
    // 블로킹 커맨드를 쓰므로 maxRetriesPerRequest:null 이 필수라 요구사항이 서로 안 맞음.
    BullModule.forRootAsync({
      useFactory: (config: ConfigService) => ({
        connection: {
          ...parseRedisConnection(config.get<string>('REDIS_URL') ?? 'redis://localhost:6379'),
          maxRetriesPerRequest: null, // BullMQ 요구사항(블로킹 커맨드 무한 대기 허용)
        },
      }),
      inject: [ConfigService],
    }),
    PrismaModule,
    RedisModule,
    CacheModule,
    ExternalApiStatsModule, // AI-SRV-012 — 외부 API(tour/kakao) 일일 호출·에러 카운터(경량, Postgres)
    S3Module,
    HealthModule,
    PlacesModule, // B2 — TourAPI 프록시(/places, /festivals, /courses, /meta)
    AuthModule, // B3 — 회원가입/로그인/JWT/약관동의
    UsersModule, // B3 — 내 정보/프로필/계정삭제
    TripsModule, // B4 — 여행 세션·기록 + 위치 자동 장소매칭
    MediaModule, // B5 — 미디어 presigned 업로드 + 인코딩/썸네일
    BlockFilterModule, // 공통 — 양방향 차단 제외 필터(@Global)
    BehaviorLoggerModule, // 공통 — 행동 이벤트 best-effort 적재(@Global, MAP-BE-014)
    SocialModule, // B6 — 좋아요/댓글/장소 찜
    FeedModule, // B6 — 개인/공개 피드
    ModerationModule, // B7 — 신고/차단/문의 + 계정·데이터 삭제
    RecommendModule, // B8 — 다축 규칙기반 추천 + 행동로그
    CoursesModule, // B9 — 다일차 코스 생성(이동수단 라우팅 + must-include 앵커 + 콜드스타트 안내)
    RegionsModule, // COM-DATA-003 — 지역 코드 표준화(TourRegion/TourRegionAlias, resolveRegion) — 컨트롤러 없음, 후속 모듈이 점진 이관 시 주입
    SettingsModule, // MP 흡수(P6) — 설정 메뉴·피드백·서비스 문서 버전관리(MP-BE-018/019/020)
    SearchModule,
    MapModule, // MAP 흡수(P1) — 지도 찜마커·검색·상세 enrich(MAP-BE-001/002/004/005/009/014/015)
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter }, // 표준 에러 응답
    { provide: APP_GUARD, useClass: AppThrottlerGuard }, // AI-SRV-013 — 요청 제한(전역, 라우트별 @Throttle/@SkipThrottle 로 오버라이드)
  ],
})
export class AppModule implements NestModule {
  // COM-SRV-005 — 모든 요청에 응답시간/requestId 로깅 미들웨어 적용.
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestLoggerMiddleware).forRoutes('*');
  }
}
