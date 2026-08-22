import './config/load-env'; // AI-SRV-001 — 다른 어떤 import 보다도 먼저: 프로파일별 .env 로드
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { resolveAppEnv, logLevelsFor } from './config/app-env';

// Prisma BigInt PK 를 JSON 직렬화 가능하게 (기본 JSON.stringify 는 BigInt 예외)
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

async function bootstrap() {
  const appEnv = resolveAppEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false, logger: logLevelsFor(appEnv) });
  const config = app.get(ConfigService);

  // 다이어리 편집기 폰트 등 공개 정적 에셋. 프론트에서는 /fonts/<파일명>으로 로드한다.
  // process.cwd()를 기준으로 잡아 로컬(ts-node)과 배포(dist/src/main.js)에서 동일하게 동작한다.
  app.useStaticAssets(join(process.cwd(), 'public'));

  // AI-SRV-013: Caddy(리버스 프록시)가 EC2 안에서 앱과 같은 호스트로 딱 한 홉만 앞에 있음
  // (08_DEPLOYMENT.md — app 은 127.0.0.1:3100 에만 바인딩) — trust proxy=1 로 정확히 그 한 홉만
  // 신뢰해서 X-Forwarded-For 의 실제 클라이언트 IP를 req.ip 로 읽는다(설정 안 하면 전부 Caddy의
  // 사설 IP로 잡혀 IP 기준 rate limit 이 사실상 전체 트래픽을 한 버킷으로 묶어버림).
  app.set('trust proxy', 1);

  // /api/v1 전역 프리픽스 (인프라 프로브용 /health 는 제외)
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });

  // CORS — 허용 origin은 CORS_ORIGINS(콤마구분) env로 관리(하드코딩 금지). 미설정 시 로컬 개발
  // 포트만 허용(운영 배포는 반드시 .env에 실제 프론트 도메인을 넣을 것 — 안 넣으면 그 도메인만 막힘,
  // 조용히 전체 허용으로 새지 않음).
  const DEFAULT_DEV_CORS_ORIGINS = ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:8081', 'http://localhost:19006'];
  const corsOrigins = (config.get<string>('CORS_ORIGINS') ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({
    origin: corsOrigins.length ? corsOrigins : DEFAULT_DEV_CORS_ORIGINS,
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization'],
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableShutdownHooks();

  // Swagger — 인터랙티브 API 문서 + 실행 콘솔 (/docs). 인증 API 는 우측 상단 Authorize 에 access 토큰 입력.
  const swaggerDoc = new DocumentBuilder()
    .setTitle('담길(DamGil) API')
    .setDescription('여행기록·숏폼 소셜·규칙기반 추천 백엔드 (B1~B8). 전역 프리픽스 `/api/v1`.')
    .setVersion('0.1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'access-token')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swaggerDoc), {
    swaggerOptions: { persistAuthorization: true },
    customSiteTitle: '담길(DamGil) API 문서',
  });

  const port = Number(config.get('PORT')) || 3000;
  await app.listen(port);
  new Logger('Bootstrap').log(`Damgil API up on http://localhost:${port} [APP_ENV=${appEnv}]  (health: /health · docs: /docs)`);
}
bootstrap();
